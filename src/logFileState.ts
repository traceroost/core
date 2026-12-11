import * as fs from 'fs'
import * as path from 'path'
import { claudeProjectsRoots, isClaudeTranscriptPath, type FileState, type LogReader } from './logReader'
import { writeFileAtomic, quarantineCorruptFile } from './fsAtomic'

// ── Log-reader file-state persistence ────────────────────────────────────────
//
// Without this, every extension activation re-parses every historical source-tool log file from
// scratch — LogReader.fileState is an in-memory Map that starts empty on every process start. This
// is pure waste today, at current scale, for anyone with more than a few weeks of log history, so
// it's fixed unconditionally rather than gated behind a scalability stress test.

export const LOG_FILE_STATE_FILENAME = 'log-file-state.json'

/**
 * Bumped when a parser fix needs some already-ingested files read again. The file was a bare
 * `{ [filePath]: FileState }` map up to version 1; from version 2 it is `{ version, files }`.
 *
 * 2: Codex output tokens used to be `output_tokens + reasoning_output_tokens` — but reasoning is
 *    already part of output_tokens, so every reasoning token was counted (and priced) twice. The
 *    stored rows keep only the inflated total (no reasoning count, no raw usage), so they can't
 *    be corrected in the database; re-parsing the Codex rollout files re-derives them, and the
 *    writer's INSERT OR REPLACE rewrites each row with the corrected tokens and cost.
 * 4: Stable trace identity: every log source is read one turn per trace,
 *    keyed by the agent's own turn id. The trace store is rebuilt empty (database/traceStore.ts),
 *    so every file within retention is read again. (3 was an interim development format.)
 * 5: Each file's state carries the trace keys its last read produced (FileState.keys), so a key a
 *    file stops producing is removed from the store (LogReader.takeRetiredKeys). The trace store
 *    is rebuilt again (TRACE_STORE_VERSION 2) to drop keys earlier builds kept that way; every file
 *    within retention is read again to record its keys.
 * 6: Signals record the steps that made them fire (LoopSignal.steps/trigger, src/signalEvidence.ts).
 *    Signals are computed from a full parsed timeline, which the database doesn't keep (tool results
 *    and short edit text are never stored), so a stored row can't be re-analyzed in place: every
 *    file within retention is read again and its rows rewritten with the evidence. The trace store
 *    is not rebuilt — keys are unchanged, so the writer's INSERT OR REPLACE updates rows in place.
 * 7: Copilot CLI input tokens used to be its `inputTokens` — but that already includes the cache
 *    reads and writes, which were then added again, so every cached token was counted twice and
 *    priced as fresh input. Its events.jsonl files within retention are read again; keys are
 *    unchanged, so rows are rewritten in place.
 * 8: Codex 0.167 (and the VS Code extension's alphas before it) stopped writing `user_message`;
 *    the prompt comes as a `UserMessage` item_completed, so those rollouts yielded no trace at all.
 *    Codex rollout files within retention are read again.
 * 9: Claude costs: a response that called a tool was left out of the trace's cost, and cache writes
 *    kept for an hour (most of Claude Code's) were priced at the 5-minute rate; the transcript's
 *    TTL split was never stored. Claude transcripts within retention are read again; keys are
 *    unchanged, so rows are rewritten in place (an OTEL row keeps its rank and takes the split
 *    from the re-read transcript, see DatabaseWriter._backfillFrom).
 * 10: Copilot CLI: a resumed session's shutdown totals were added once per run. Copilot Chat: a
 *    compacted log or a re-sent prompt put every later update on the wrong request, and the
 *    current format's prompt tokens and served model were never read. OpenCode: a multi-step
 *    message counted only its last step, older records counted reasoning twice, subagent sessions
 *    were left out, and OpenCode 2.x's own tables were never read. Cursor CLI: every turn started
 *    at the file's creation, though each prompt is stamped with its time. Those files are read again,
 *    keeping their recorded keys, so a request a Copilot Chat log no longer holds is retired.
 * 11: Claude skills: each turn now records the skills listed to the agent and the ones it loaded
 *    (claudeSkills.ts, sessions.skills). Claude transcripts within retention are read again, as in
 *    9; keys are unchanged, and an OTEL row takes the skills from the re-read transcript
 *    (DatabaseWriter._backfillFrom).
 * 12: Codex: a prompt queued while a turn ran (Codex starts it about a tenth of a second after the
 *    running turn completes) was merged into that turn. Codex rollouts within retention are read
 *    again, keeping their recorded keys: the earlier turn is rewritten with only its own tokens,
 *    and the queued turn is added.
 */
export const LOG_FILE_STATE_VERSION = 12

/** A Copilot CLI session log: `<session-state>/<session id>/events.jsonl`. */
const COPILOT_CLI_EVENTS = /[\\/]session-state[\\/][^\\/]+[\\/]events\.jsonl$/
/** A Codex rollout: `<sessions>/YYYY/MM/DD/rollout-*.jsonl`. */
const CODEX_ROLLOUT = /[\\/]rollout-[^\\/]*\.jsonl$/
/** A Copilot Chat log or snapshot: `.../chatSessions/<id>.jsonl|.json` (or emptyWindowChatSessions). */
const COPILOT_CHAT = /[\\/](?:chatSessions|emptyWindowChatSessions)[\\/][^\\/]+\.jsonl?$/
/** OpenCode's database. */
const OPENCODE_DB = /[\\/]opencode\.db$/
/** A Cursor CLI transcript: `.../agent-transcripts/<id>/<id>.jsonl`. */
const CURSOR_TRANSCRIPT = /[\\/]agent-transcripts[\\/][^\\/]+[\\/][^\\/]+\.jsonl$/

export function readLogFileState(storageDir: string, log?: (msg: string) => void): { version: number; files: Record<string, FileState> } {
  const file = path.join(storageDir, LOG_FILE_STATE_FILENAME)
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch { return { version: LOG_FILE_STATE_VERSION, files: {} } } // missing — start empty
  try {
    const raw = JSON.parse(text) as unknown
    if (raw && typeof raw === 'object') {
      const obj = raw as { version?: unknown; files?: unknown }
      if (typeof obj.version === 'number' && obj.files && typeof obj.files === 'object') {
        return { version: obj.version, files: obj.files as Record<string, FileState> }
      }
      return { version: 1, files: raw as Record<string, FileState> }
    }
  } catch { /* unreadable — quarantined below, then start empty */ }
  // A file that exists but doesn't parse (a torn write from a crash) is moved aside rather than
  // overwritten by the next writeLogFileState, so it can still be inspected; every file within
  // retention is re-parsed, as it would be after a fresh install.
  const aside = quarantineCorruptFile(file)
  log?.(`[TraceRoost] ${LOG_FILE_STATE_FILENAME} could not be parsed${aside ? `; moved it to ${aside}` : ''}; re-reading every log file within retention.`)
  return { version: LOG_FILE_STATE_VERSION, files: {} }
}

/** Only called once the parsed sessions are on disk, so an interrupted upgrade (re-parse) is
 *  simply redone on the next activation: the old-version file is still there. Written atomically
 *  (temp + rename): a torn file here would otherwise cost a full re-parse of the whole history. */
export function writeLogFileState(storageDir: string, files: Record<string, FileState>): void {
  try {
    writeFileAtomic(path.join(storageDir, LOG_FILE_STATE_FILENAME),
      JSON.stringify({ version: LOG_FILE_STATE_VERSION, files }), { mode: 0o600 })
  } catch { /* non-fatal — worst case, the next activation re-parses from scratch */ }
}

/**
 * Restores the persisted file state into `lr` before its first scan, applying any upgrade the
 * stored version predates. Returns how many files the upgrade forgot (they're re-parsed).
 * Files last modified before the retention cutoff are left alone: re-parsing them would only
 * bring back sessions retention already deleted.
 */
export function restoreLogFileState(lr: LogReader, storageDir: string, retentionDays: number, log?: (msg: string) => void): number {
  const { version, files } = readLogFileState(storageDir, log)
  let forgotten = 0
  // Versions 5 and 6 re-read every file within retention, which covers every earlier upgrade's
  // re-read.
  const cutoffMs = Date.now() - retentionDays * 86_400_000
  const forget = (match: (filePath: string) => boolean) => {
    for (const [filePath, state] of Object.entries(files)) {
      if (state.mtimeMs >= cutoffMs && match(filePath)) {
        delete files[filePath]
        forgotten++
      }
    }
  }
  // Read again on the next pass, but keep the keys the last read produced, so a key the re-read no
  // longer yields is retired (LogReader.takeRetiredKeys).
  const reread = (match: (filePath: string) => boolean) => {
    for (const [filePath, state] of Object.entries(files)) {
      if (state.mtimeMs >= cutoffMs && match(filePath)) {
        files[filePath] = { bytesRead: -1, mtimeMs: -1, ...(state.keys ? { keys: state.keys } : {}) }
        forgotten++
      }
    }
  }
  if (version < 6) forget(() => true)
  else {
    if (version < 7) forget(filePath => COPILOT_CLI_EVENTS.test(filePath))
    if (version < 8) forget(filePath => CODEX_ROLLOUT.test(filePath))
    // 9 and 11 both re-read every Claude transcript.
    if (version < 11) {
      const roots = claudeProjectsRoots()
      forget(filePath => isClaudeTranscriptPath(filePath, roots))
    }
    if (version < 10) reread(filePath => COPILOT_CLI_EVENTS.test(filePath) || COPILOT_CHAT.test(filePath) || OPENCODE_DB.test(filePath) || CURSOR_TRANSCRIPT.test(filePath))
    // 8 already forgot every rollout, so it's read in full anyway.
    if (version >= 8 && version < 12) reread(filePath => CODEX_ROLLOUT.test(filePath))
  }
  lr.importFileState(files)
  return forgotten
}
