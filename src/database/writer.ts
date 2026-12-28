import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { entryTexts } from '../conversationSearch'
import type { SessionSummaryCard, TimelineEntry, EditDetail } from '../summarizers/summarizerTypes'
import { calcSessionCostUsd } from '../pricing'
import { bumpSessionsVersion } from './sessionsVersion'
import { conversationKey, callRequestIds, otelMissedCalls } from '../claudeConversation'
import { sourceRankOf } from '../traceIdentity'

// Strings below this length are kept inline in the DB row rather than written to a blob file.
const BLOB_MIN_LENGTH = 512

// Minimal sql.js surface needed for write operations.
interface WriteableDb {
  run(sql: string, params?: unknown[]): void
  exec(sql: string, params?: unknown[]): Array<{ columns: string[]; values: unknown[][] }>
  prepare(sql: string): PreparedStatement
}
interface PreparedStatement {
  run(params?: unknown[]): void
  step(): boolean
  get(): unknown[]
  reset(): void
  free(): void
}

const INSERT_SESSION_SQL = `INSERT OR REPLACE INTO sessions (
        session_id, trace_id, source, workspace, project_path, model,
        start_time, duration_ms, turns, input_tokens, output_tokens,
        cache_read_tokens, cache_create_tokens, cache_create_1h_tokens, cache_hit_rate,
        total_tool_calls, total_llm_calls, errors, outcome,
        is_sidechain, speed, user_request, tool_counts, loop_signals,
        files_read, files_changed, files_written, files_searched, files_changed_note, cost_usd,
        data_source, models, one_shot_stats, initiator, conversation_id,
        language, language_secondary, files_changed_count, lines_added, lines_removed,
        derived, source_rank, subagent_count, git_branch, skills, capture_gaps
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,
        COALESCE(?, (SELECT git_branch FROM sessions WHERE session_id = ?)),
        COALESCE(?, (SELECT skills FROM sessions WHERE session_id = ?)), ?)`

// sessions.created_at's column default (schema.ts) — what every INSERT OR REPLACE of a row sets.
const CREATED_AT_NOW_SQL = "CAST(strftime('%s', 'now') AS INTEGER) * 1000"

const INSERT_TIMELINE_SQL = `INSERT INTO timeline_entries (
        session_id, span_id, position, type, label, model,
        input_tokens, output_tokens, cache_read_tokens, cache_create_tokens, cache_create_1h_tokens,
        request_id, ttft, duration_ms, action, decision,
        is_error, error_message, timestamp, has_blob
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`

const INSERT_CONVERSATION_TEXT_SQL = `INSERT INTO conversation_text (session_id, position, kind, text) VALUES (?,?,?,?)`

const INSERT_EDIT_SQL = `INSERT INTO edit_details (timeline_entry_id, file_path, tool_name, has_blob)
       VALUES (?,?,?,?)`

/**
 * Prepares each distinct statement once for the length of one synchronous write transaction —
 * compiling the SQL again for every timeline row was most of the cost of a write. Statements
 * must not outlive the synchronous block: sql.js frees them all on export() (every save).
 */
class StatementCache {
  private readonly stmts = new Map<string, PreparedStatement>()
  constructor(private readonly db: WriteableDb) {}
  get(sql: string): PreparedStatement {
    let stmt = this.stmts.get(sql)
    if (!stmt) {
      stmt = this.db.prepare(sql)
      this.stmts.set(sql, stmt)
    }
    return stmt
  }
  run(sql: string, params: unknown[]): void {
    this.get(sql).run(params)
  }
  lastInsertRowId(): number {
    const stmt = this.get('SELECT last_insert_rowid()')
    try {
      stmt.step()
      return (stmt.get()[0] as number) ?? 0
    } finally {
      stmt.reset()
    }
  }
  freeAll(): void {
    for (const stmt of this.stmts.values()) {
      try { stmt.free() } catch { /* already freed */ }
    }
    this.stmts.clear()
  }
}

export class DatabaseWriter {
  private readonly pending = new Map<string, { card: SessionSummaryCard; workspace: string }>()
  private drainPromise: Promise<void> = Promise.resolve()
  private writing = false
  private _generation = 0  // incremented by clearAll() to abort in-flight drains
  private readonly vscodeFs: typeof vscode.workspace.fs
  // sessionId → fingerprint of every value the last complete _writeOnce of that session put in
  // the database (session row, timeline rows, edit rows) — see _writeOnce. The 30 s log tick
  // re-parses a growing transcript whole; the log reader already drops turns whose card didn't
  // change, but a restart or an OTEL tick still hands back cards identical to the stored rows;
  // this is what lets those be skipped instead of deleted and reinserted row by row.
  private readonly writtenFingerprints = new Map<string, string>()

  constructor(
    private readonly db: WriteableDb,
    private readonly storageUri: vscode.Uri,
    private readonly log: (msg: string) => void,
    vscodeFs?: typeof vscode.workspace.fs,
  ) {
    this.vscodeFs = vscodeFs ?? vscode.workspace.fs
  }

  /**
   * `workspace` is a fallback (typically the currently-open VS Code folder), not a source of
   * truth — it has no relation to where the session's agent actually ran. Prefer whatever the
   * summarizer already resolved onto `card.workspace` (e.g. a real `cwd` OTEL attribute, or an
   * inferred path from touched files) and only fall back to the VS Code folder when the
   * summarizer came up empty (Copilot's OTEL path always does; Claude's file-path heuristic
   * sometimes does). Previously this unconditionally overwrote `card.workspace`, silently
   * discarding a correct summarizer-derived value in favor of whatever folder happened to be
   * open in that window — the main cause of inconsistent repo names across OTEL sessions.
   */
  enqueue(card: SessionSummaryCard, workspace: string): void {
    // A Claude OTEL card whose transcript join is still on hold has a provisional id — it is
    // persisted once the join settles (see claudeTurnJoin.ts), never under the provisional one.
    if (card.keyPending) return
    // Source precedence (stable trace identity): log and OTEL cards of a turn share one key, and a
    // lower-rank card never replaces a higher-rank row — a transcript re-scan after the OTEL card
    // landed keeps the OTEL row. Within a rank the newer card wins. Checked again at write time.
    try {
      const stored = this._storedRow(card.sessionId)
      const completeness = stored ? this._completeness(card, stored.dataSource, () => this._storedRequestIds(card.sessionId)) : null
      if (stored !== null && stored.rank > sourceRankOf(card) && completeness !== 'replace') {
        this._backfillFrom(card)
        return
      }
      if (completeness === 'keep') return
    } catch { /* non-fatal — proceed to enqueue */ }
    // The same rule against a card still waiting to be written: a transcript card queued behind a
    // higher-rank OTEL card for its key (both waiting while another write is in flight) would
    // otherwise replace it in `pending`, and the OTEL card, which no new span may ever re-send,
    // would be lost. Keep the queued card, with what only the transcript knows carried onto it.
    const queued = this.pending.get(card.sessionId)?.card
    const queuedCompleteness = queued ? this._completeness(card, queued.dataSource === 'log' ? 'log' : 'otel', () => callRequestIds(queued)) : null
    if (queuedCompleteness === 'keep') return
    if (queued && sourceRankOf(queued) > sourceRankOf(card) && queuedCompleteness !== 'replace') {
      queued.conversationId ??= card.conversationId
      queued.subagentCount ??= card.subagentCount
      queued.gitBranch ??= card.gitBranch
      queued.skills ??= card.skills
      if (queued.cacheCreateTokens === card.cacheCreateTokens) queued.cacheCreate1hTokens ??= card.cacheCreate1hTokens
      return
    }
    const resolvedWorkspace = card.workspace || workspace
    card.workspace = resolvedWorkspace
    this.pending.set(card.sessionId, { card, workspace: resolvedWorkspace })
    if (!this.writing) {
      this.drainPromise = this._drain()
    }
  }

  /**
   * Claude only: a turn's transcript and OTEL copies compared call by call (claudeConversation.ts
   * otelMissedCalls), `card` against the copy already held (stored or queued). 'replace': the
   * incoming transcript has calls the held OTEL copy missed, so it replaces that copy despite its
   * lower rank. 'keep': the incoming OTEL copy missed calls the held transcript has, so it must not
   * replace it. null: the usual rank rules decide. `heldIds` is only read when needed.
   */
  private _completeness(card: SessionSummaryCard, held: 'log' | 'otel', heldIds: () => Set<string>): 'replace' | 'keep' | null {
    if (card.source !== 'claude_code' || card.dataSource === held) return null
    if (card.dataSource === 'log') return otelMissedCalls(heldIds(), callRequestIds(card)) ? 'replace' : null
    return otelMissedCalls(callRequestIds(card), heldIds()) ? 'keep' : null
  }

  /** The request ids of a stored session's calls (timeline_entries.request_id). */
  private _storedRequestIds(sessionId: string): Set<string> {
    const rows = this.db.exec('SELECT request_id FROM timeline_entries WHERE session_id = ? AND request_id IS NOT NULL', [sessionId])
    return new Set((rows[0]?.values ?? []).map(r => String(r[0])))
  }

  /** What a write needs to know about the stored row, in one lookup: its source rank, and — for an
   *  OTEL row — its call count (see _isDowngradeOfStoredOtelRow). Null when there is no row. */
  private _storedRow(sessionId: string): { rank: number; otelCalls: number | null; dataSource: 'log' | 'otel' } | null {
    const rows = this.db.exec(
      'SELECT source_rank, data_source, total_llm_calls, input_tokens, output_tokens, total_tool_calls FROM sessions WHERE session_id = ?',
      [sessionId],
    )
    const row = rows[0]?.values[0]
    if (!row) return null
    const rank = sourceRankOf({
      sourceRank: (row[0] as number | null) ?? undefined,
      dataSource: row[1] === 'log' ? 'log' : 'otel',
      totalLlmCalls: Number(row[2] ?? 0),
      inputTokens: Number(row[3] ?? 0),
      outputTokens: Number(row[4] ?? 0),
    })
    return { rank, otelCalls: row[1] === 'otel' ? Number(row[2] ?? 0) + Number(row[5] ?? 0) : null, dataSource: row[1] === 'log' ? 'log' : 'otel' }
  }

  /** A lower-rank card that lost to the stored row still carries what only its source knows: the
   *  conversation it belongs to, how many subagents it folded, the branch it recorded, and (a
   *  Claude transcript) which of its cache writes had a 1-hour TTL. That split is only taken when
   *  both sources count the same cache writes, so it can never land on different numbers. */
  private _backfillFrom(card: SessionSummaryCard): void {
    const conversation = conversationKey(card)
    // What the 1-hour writes add to the cost: the card priced as it is, less the card priced with
    // every write at the 5-minute rate. Added to the stored cost_usd in the same statement that
    // takes the split, so only once (SET reads the row as it was before the update).
    const oneHour = card.cacheCreate1hTokens ?? 0
    const surcharge = oneHour > 0
      ? calcSessionCostUsd(card) - calcSessionCostUsd({
        ...card, cacheCreate1hTokens: undefined,
        timeline: card.timeline.map(e => ({ ...e, cacheCreate1hTokens: undefined })),
      })
      : 0
    this.db.run(
      `UPDATE sessions SET conversation_id = COALESCE(conversation_id, ?), subagent_count = COALESCE(subagent_count, ?),
        git_branch = COALESCE(git_branch, ?), skills = COALESCE(skills, ?),
        cost_usd = cost_usd + CASE WHEN cache_create_1h_tokens IS NULL AND cache_create_tokens = ? THEN ? ELSE 0 END,
        cache_create_1h_tokens = COALESCE(cache_create_1h_tokens, CASE WHEN cache_create_tokens = ? THEN ? END)
        WHERE session_id = ?`,
      [conversation, card.subagentCount ?? null, card.gitBranch ?? null, card.skills ? JSON.stringify(card.skills) : null,
        card.cacheCreateTokens, oneHour > 0 ? surcharge : 0,
        card.cacheCreateTokens, oneHour > 0 ? oneHour : null, card.sessionId],
    )
    bumpSessionsVersion(this.db)
  }


  /** Removes any synthetic placeholder session (session_id LIKE 'synth-%') for the given traceId. */
  deleteSynthSession(traceId: string): void {
    // Runs for every persisted live card. LIKE is case-insensitive, so it can't use the primary-key
    // index and scanned the whole table (~7 ms at 20k sessions, almost always to delete nothing);
    // the range on session_id ('.' sorts right after '-') confines it to the synth- ids.
    try {
      this.db.run(
        `DELETE FROM sessions WHERE session_id >= 'synth-' AND session_id < 'synth.'
          AND session_id LIKE 'synth-%' AND trace_id = ?`,
        [traceId],
      )
      // Only a real delete invalidates the listSessions() memo.
      if (Number(this.db.exec('SELECT changes()')[0]?.values[0]?.[0] ?? 0) > 0) bumpSessionsVersion(this.db)
    } catch { /* ignore — non-fatal */ }
  }

  /**
   * Removes the log-sourced rows of `keys` — keys a re-read log file no longer produces
   * (LogReader.takeRetiredKeys). A row an OTEL card wrote stays: that key is held by its own
   * evidence. Timeline and edit rows go with the session row (ON DELETE CASCADE). Returns the
   * keys actually removed.
   */
  deleteLogSessions(keys: readonly string[]): string[] {
    if (keys.length === 0) return []
    const removed: string[] = []
    for (const key of keys) {
      const queued = this.pending.get(key)
      if (queued && queued.card.dataSource === 'log') this.pending.delete(key)
      try {
        const rows = this.db.exec(`SELECT 1 FROM sessions WHERE session_id = ? AND data_source = 'log'`, [key])
        if ((rows[0]?.values.length ?? 0) === 0) continue
        this.db.run(`DELETE FROM sessions WHERE session_id = ? AND data_source = 'log'`, [key])
        this.writtenFingerprints.delete(key)
        removed.push(key)
      } catch (err) {
        this.log(`DatabaseWriter: could not remove retired session ${key}: ${err}`)
      }
    }
    if (removed.length > 0) bumpSessionsVersion(this.db)
    return removed
  }

  async drain(): Promise<void> {
    return this.drainPromise
  }

  /** Records that `count` hashed traces were just successfully sent to the cloud (one row per
   *  forwarding drain batch — see the Cloud upload sender's `recordSent`, reached via
   *  cloudBridge.ts). Backs the Team panel's transport transparency stats
   *  (`DatabaseReader.queryTraceSendStats`). */
  recordTraceSent(count: number, at: number): void {
    if (count <= 0) return
    this.db.run('INSERT INTO trace_sends (sent_at, count) VALUES (?, ?)', [at, count])
  }

  /**
   * Writes import cards directly in one synchronous transaction, bypassing the
   * async enqueue/drain pipeline. Safe to call while a drain is in progress
   * because _writeOnce always commits its transaction before suspending at an
   * await point, so there is never an open transaction when we enter here.
   */
  importCards(cards: SessionSummaryCard[]): void {
    if (cards.length === 0) return
    const stmts = new StatementCache(this.db)
    this.db.run('BEGIN')
    try {
      for (const card of cards) {
        this.writtenFingerprints.delete(card.sessionId)
        this._writeSessionRow(stmts, card, card.workspace)
      }
      stmts.freeAll()
      this.db.run('COMMIT')
    } catch (err) {
      stmts.freeAll()
      try { this.db.run('ROLLBACK') } catch { /* ignore */ }
      throw err
    } finally {
      bumpSessionsVersion(this.db)
    }
  }

  clearAll(): void {
    // Increment generation so any _drain() currently awaiting _writeOnce() will
    // see the mismatch and abort before writing further sessions to the DB.
    this._generation++
    this.pending.clear()
    this.writtenFingerprints.clear()
    try {
      // Delete order respects FK constraints (child tables first).
      // CASCADE would handle it, but explicit order is clearer.
      this.db.run('DELETE FROM edit_details')
      this.db.run('DELETE FROM conversation_text')
      this.db.run('DELETE FROM timeline_entries')
      this.db.run('DELETE FROM sessions')
    } catch (err) {
      this.log(`DatabaseWriter.clearAll error: ${err}`)
    }
    bumpSessionsVersion(this.db)
  }

  dispose(): void {
    void this.drain()
  }

  private async _drain(): Promise<void> {
    this.writing = true
    while (this.pending.size > 0) {
      // clearAll() empties `pending`, so whatever is in it now was enqueued after the last clear
      // and is current — only the rest of a batch taken before a clear is abandoned. (Breaking out
      // of the loop instead stranded a card enqueued while a write was in flight: `writing` was
      // still true, so enqueue() started no drain, and the card sat in `pending` until the next.)
      const gen = this._generation
      const batch = [...this.pending.entries()]
      this.pending.clear()
      for (const [, { card, workspace }] of batch) {
        if (this._generation !== gen) break  // abort between writes too
        await this._writeOnce(card, workspace).catch(err => {
          this.log(`DatabaseWriter write error for session ${card.sessionId}: ${err}`)
        })
      }
    }
    this.writing = false
  }

  /**
   * An OTEL card is re-summarized from the in-memory span window on every update. If that window
   * ever lost part of a run (the store's hard memory cap), the new card would have fewer calls
   * than the row already stored — never let it replace that richer row.
   */
  private _isDowngradeOfStoredOtelRow(card: SessionSummaryCard, stored: { otelCalls: number | null } | null): boolean {
    if (card.dataSource !== 'otel' || stored === null || stored.otelCalls === null) return false
    return stored.otelCalls > card.totalLlmCalls + card.totalToolCalls
  }

  private async _writeOnce(card: SessionSummaryCard, workspace: string): Promise<void> {
    // One lookup of the stored row serves the downgrade check, the precedence check and the
    // unchanged-row check below (three separate SELECTs per card before).
    const stored = this._storedRow(card.sessionId)
    if (this._isDowngradeOfStoredOtelRow(card, stored)) {
      this.log(`DatabaseWriter: kept stored session ${card.sessionId}; incoming card has fewer calls`)
      return
    }
    // Precedence again at write time: a higher-rank card may have been written since enqueue.
    const storedRank = stored?.rank ?? null
    const completeness = stored ? this._completeness(card, stored.dataSource, () => this._storedRequestIds(card.sessionId)) : null
    if (storedRank !== null && storedRank > sourceRankOf(card) && completeness !== 'replace') {
      this._backfillFrom(card)
      return
    }
    if (completeness === 'keep') {
      this.log(`DatabaseWriter: kept stored transcript of ${card.sessionId}; the OTel copy missed some of its calls`)
      return
    }
    // Everything the rows below will hold, computed up front: if it's exactly what this writer
    // last wrote for this session, and that row is still there (nothing but this writer rewrites
    // a session's rows; a delete — retention — removes them outright), rewriting would only reproduce the same rows, so skip it. Blob files are
    // write-once per span id, and a fingerprint is only recorded once they were all written.
    const sessionParams = this._sessionRowParams(card, workspace)
    const timelineParams = card.timeline.map((entry, i) => this._timelineEntryParams(card.sessionId, entry, i))
    const editParams = card.timeline.map(entry => entry.editDetails?.map(ed => this._editDetailParams(ed)))
    const fingerprint = crypto.createHash('sha1')
      .update(JSON.stringify([sessionParams, timelineParams, editParams]))
      .digest('base64')
    const unchanged = this.writtenFingerprints.get(card.sessionId) === fingerprint && stored !== null
    this.writtenFingerprints.delete(card.sessionId)

    const stmts = new StatementCache(this.db)
    this.db.run('BEGIN')
    try {
      if (unchanged) {
        // The one value a rewrite would still have changed: REPLACE re-applies the column default.
        this.db.run(`UPDATE sessions SET created_at = ${CREATED_AT_NOW_SQL} WHERE session_id = ?`, [card.sessionId])
      } else {
        stmts.run(INSERT_SESSION_SQL, sessionParams)
        // Delete-then-reinsert: no stable PK on timeline_entries to upsert against.
        // CASCADE on the FK handles edit_details cleanup.
        this.db.run('DELETE FROM timeline_entries WHERE session_id = ?', [card.sessionId])
        this.db.run('DELETE FROM conversation_text WHERE session_id = ?', [card.sessionId])

        for (let i = 0; i < card.timeline.length; i++) {
          stmts.run(INSERT_TIMELINE_SQL, timelineParams[i])
          const edits = editParams[i]
          if (edits) {
            // Read before any other insert: lastInsertRowId is the timeline row's only until then.
            const entryId = stmts.lastInsertRowId()
            for (const params of edits) {
              stmts.run(INSERT_EDIT_SQL, [entryId, ...params])
            }
          }
          for (const [kind, text] of entryTexts(card.timeline[i])) {
            stmts.run(INSERT_CONVERSATION_TEXT_SQL, [card.sessionId, i, kind, text])
          }
        }
      }
      stmts.freeAll()
      this.db.run('COMMIT')
    } catch (err) {
      stmts.freeAll()
      try { this.db.run('ROLLBACK') } catch { /* ignore rollback errors */ }
      throw err
    } finally {
      // The unchanged path only refreshes created_at, which no session card carries — keeping the
      // listSessions() memo valid instead of re-reading every stored row on the next refresh.
      if (!unchanged) bumpSessionsVersion(this.db)
    }
    if (unchanged) {
      this.writtenFingerprints.set(card.sessionId, fingerprint)
      return
    }

    // Blob writes are async and intentionally outside the transaction.
    let blobsWritten = true
    for (const entry of card.timeline) {
      if (!await this._writeBlobsForEntry(entry)) blobsWritten = false
    }
    if (blobsWritten) this.writtenFingerprints.set(card.sessionId, fingerprint)
  }

  private _writeSessionRow(stmts: StatementCache, card: SessionSummaryCard, workspace: string): void {
    stmts.run(INSERT_SESSION_SQL, this._sessionRowParams(card, workspace))
  }

  private _sessionRowParams(card: SessionSummaryCard, workspace: string): unknown[] {
    const costUsd = this._computeSessionCost(card)
    return [
      card.sessionId,
      card.traceId,
      card.source,
      workspace,
      null,           // project_path — not yet on SessionSummaryCard
      card.model,
      Date.parse(card.startTime) || 0,
      card.durationMs,
      card.turns,
      card.inputTokens,
      card.outputTokens,
      card.cacheReadTokens,
      card.cacheCreateTokens,
      card.cacheCreate1hTokens ?? null,
      card.cacheHitRate,
      card.totalToolCalls,
      card.totalLlmCalls,
      card.errors,
      card.outcome,
      0,              // is_sidechain — not yet on SessionSummaryCard
      null,           // speed — not yet on SessionSummaryCard
      card.userRequest,
      JSON.stringify(card.toolCounts),
      JSON.stringify(card.loopSignals),
      JSON.stringify(card.filesRead),
      JSON.stringify(card.filesChanged),
      JSON.stringify((card.filesWritten ?? []).slice(0, 50)),
      JSON.stringify(card.filesSearched),
      card.filesChangedNote ?? null,
      costUsd,
      card.dataSource,
      JSON.stringify(card.models ?? (card.model ? [card.model] : [])),
      JSON.stringify(card.oneShotStats ?? {}),
      card.initiator ?? null,
      conversationKey(card),
      card.language ?? null,
      card.languageSecondary ?? null,
      card.filesChangedCount ?? null,
      card.linesAdded ?? null,
      card.linesRemoved ?? null,
      card.derived ? 1 : 0,
      sourceRankOf(card),
      card.subagentCount ?? null,
      // An OTEL card replacing the transcript's row keeps the branch the transcript recorded.
      card.gitBranch ?? null,
      card.sessionId,
      // Likewise the skills (claudeSkills.ts): only the transcript reports them.
      card.skills ? JSON.stringify(card.skills) : null,
      card.sessionId,
      // Not carried over: a card read again after its trace finished has no gaps left, and that
      // must clear the ones it had while it ran (captureGaps.ts).
      card.captureGaps && card.captureGaps.length > 0 ? JSON.stringify(card.captureGaps) : null,
    ]
  }

  /**
   * Sessions can span more than one model (a Task-tool subagent on a cheaper model,
   * a mid-session /model switch, etc.), and long-context surcharges are per API call —
   * so whenever the timeline carries per-call tokens, each call is priced at its own
   * model (tier included) and summed. Only without per-call data does this fall back to
   * the aggregate totals at flat rates. Shared with the webview via calcSessionCostUsd.
   */
  private _computeSessionCost(card: SessionSummaryCard): number {
    return calcSessionCostUsd(card)
  }

  private _timelineEntryParams(sessionId: string, entry: TimelineEntry, position: number): unknown[] {
    const hasBlob = [entry.responseText, entry.thinking, entry.toolInput, entry.fullResult]
      .some(v => v && v.length >= BLOB_MIN_LENGTH)

    return [
      sessionId,
      entry.spanId,
      position,
      entry.type,
      entry.label,
      entry.model ?? null,
      entry.inputTokens ?? null,
      entry.outputTokens ?? null,
      entry.cacheReadTokens ?? null,
      entry.cacheCreateTokens ?? null,
      entry.cacheCreate1hTokens ?? null,
      entry.requestId ?? null,
      entry.ttft ?? null,
      entry.durationMs,
      entry.action ?? null,
      entry.decision ?? null,
      entry.isError ? 1 : 0,
      entry.errorMessage ?? null,
      entry.timestamp,
      hasBlob ? 1 : 0,
    ]
  }

  /** INSERT_EDIT_SQL's parameters after the leading timeline_entry_id. */
  private _editDetailParams(ed: EditDetail): unknown[] {
    const hasBlob = [ed.oldString, ed.newString, ed.content]
      .some(v => v && v.length >= BLOB_MIN_LENGTH)
    return [ed.filePath, ed.toolName ?? null, hasBlob ? 1 : 0]
  }

  /** False when any blob write failed (already logged). */
  private async _writeBlobsForEntry(entry: TimelineEntry): Promise<boolean> {
    let ok = true
    const entryFields: Array<[string | undefined, string]> = [
      [entry.responseText, `${entry.spanId}-response.txt`],
      [entry.thinking,     `${entry.spanId}-thinking.txt`],
      [entry.toolInput,    `${entry.spanId}-tool-input.txt`],
      [entry.fullResult,   `${entry.spanId}-full-result.txt`],
    ]
    for (const [value, filename] of entryFields) {
      if (value && value.length >= BLOB_MIN_LENGTH) {
        if (!await this._writeBlob(filename, value)) ok = false
      }
    }

    if (entry.editDetails) {
      for (let i = 0; i < entry.editDetails.length; i++) {
        const ed = entry.editDetails[i]
        const editId = `${entry.spanId}-${i}`
        const edFields: Array<[string | undefined, string]> = [
          [ed.oldString,              `${editId}-old.txt`],
          [ed.newString ?? ed.content, `${editId}-new.txt`],
        ]
        for (const [value, filename] of edFields) {
          if (value && value.length >= BLOB_MIN_LENGTH) {
            if (!await this._writeBlob(filename, value)) ok = false
          }
        }
      }
    }
    return ok
  }

  /** False when the write failed (logged here). */
  private async _writeBlob(filename: string, content: string): Promise<boolean> {
    const fileUri = vscode.Uri.joinPath(this.storageUri, 'blobs', filename)
    try {
      await this.vscodeFs.stat(fileUri)
      return true  // already exists; span content is immutable
    } catch {
      // file absent — proceed to write
    }
    try {
      await this.vscodeFs.writeFile(fileUri, Buffer.from(content, 'utf8'))
      return true
    } catch (err) {
      this.log(`DatabaseWriter: blob write failed for ${filename}: ${err}`)
      return false
    }
  }
}
