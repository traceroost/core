/**
 * One turn of an agent conversation can arrive two ways: live OTEL and the agent's on-disk log.
 * With stable trace identity (traceIdentity.ts) both copies carry the same
 * canonical key, so "counting it once" is no longer an overlap guess: it is the same key, and
 * source precedence decides which copy the row shows — a lower-rank card never replaces a
 * higher-rank one, within a rank the newer wins. The VS Code extension applies that in the
 * database writer (database/writer.ts); the standalone server applies it when it merges its OTEL
 * and log-sourced cards (mergeCardsByKey below) — same rule, so both surfaces agree.
 */
import type { SessionSummaryCard } from './summarizers/summarizerTypes'
import { sourceRankOf } from './traceIdentity'

/** The conversation a card belongs to — what the conversation marker groups by: the log
 *  parser's conversationId, else (a Claude OTEL card) Claude Code's own session id. */
export function conversationKey(card: SessionSummaryCard): string | null {
  if (card.conversationId) return card.conversationId
  return card.source === 'claude_code' && card.claudeSessionId ? card.claudeSessionId : null
}

/**
 * The cards to list for `otelCards` + `logCards`: one per key. When both sources have a card for
 * a key, the higher source rank wins (a tie goes to the OTEL card, which is rebuilt live); what
 * only the losing card knows — its conversation, its folded subagent count — is carried over.
 * Never mutates the input cards.
 */
export function mergeCardsByKey(otelCards: SessionSummaryCard[], logCards: Iterable<SessionSummaryCard>): SessionSummaryCard[] {
  const logs = [...logCards]
  const byKey = new Map<string, SessionSummaryCard>()
  for (const c of withoutTranscribedStandIns(otelCards, logs)) byKey.set(c.sessionId, c)
  const merged: SessionSummaryCard[] = []
  for (const log of logs) {
    const otel = byKey.get(log.sessionId)
    if (!otel) { merged.push(log); continue }
    const winner = sourceRankOf(log) > sourceRankOf(otel) || otelMissedCalls(callRequestIds(otel), callRequestIds(log)) ? log : otel
    const loser = winner === log ? otel : log
    const extra: Partial<SessionSummaryCard> = {}
    if (!winner.conversationId && loser.conversationId) extra.conversationId = loser.conversationId
    if (winner.subagentCount === undefined && loser.subagentCount !== undefined) extra.subagentCount = loser.subagentCount
    // The transcript recorded the branch; an OTEL card for the same turn doesn't carry one.
    if (!winner.gitBranch && loser.gitBranch) extra.gitBranch = loser.gitBranch
    // Skills are read from the transcript only (claudeSkills.ts).
    if (!winner.skills && loser.skills) extra.skills = loser.skills
    byKey.set(log.sessionId, Object.keys(extra).length > 0 ? { ...winner, ...extra } : winner)
  }
  return [...byKey.values(), ...merged]
}

/** The Anthropic request ids of a card's model calls (Claude OTEL `request_id`, transcript
 *  `requestId`). Empty for a source or an agent version that records none. */
export function callRequestIds(card: Pick<SessionSummaryCard, 'timeline'>): Set<string> {
  const ids = new Set<string>()
  for (const e of card.timeline ?? []) if (e.requestId) ids.add(e.requestId)
  return ids
}

/**
 * Whether a turn's OTEL copy missed model calls its transcript recorded: the transcript has a
 * request id the OTEL copy doesn't. OTEL only sees what was exported while a collector listened,
 * so a turn already running when the collector started (or one whose spans were dropped) is
 * partial there, subagents included, and the transcript holds the whole turn. That copy then
 * wins whatever the source ranks say, or the turn's tokens and cost would be short. An OTEL copy
 * with no request ids at all (an agent version that records none) is never judged this way.
 * Shared by mergeCardsByKey and database/writer.ts, so both surfaces keep the same copy.
 */
export function otelMissedCalls(otelIds: ReadonlySet<string>, transcriptIds: Iterable<string>): boolean {
  if (otelIds.size === 0) return false
  for (const id of transcriptIds) if (!otelIds.has(id)) return true
  return false
}

/** A Claude OTEL turn whose root span hasn't arrived (still running, or never sent: Claude Code
 *  exited, or a background-task turn) is listed under a stand-in `synth-` key, so it can never
 *  share a key with its transcript copy and both were counted: the turn's tokens and cost twice.
 *  Its model calls carry Anthropic's request id, which the transcript records on the same calls,
 *  so a stand-in with any request id in a transcript turn of the same Claude session is that turn:
 *  it is dropped and the transcript copy listed. */
function withoutTranscribedStandIns(otelCards: SessionSummaryCard[], logCards: SessionSummaryCard[]): SessionSummaryCard[] {
  const standIns = otelCards.filter(c => c.sessionId.startsWith('synth-') && c.source === 'claude_code' && c.claudeSessionId)
  if (standIns.length === 0) return otelCards
  const sessions = new Set(standIns.map(c => c.claudeSessionId))
  const transcribed = new Set<string>()
  for (const log of logCards) {
    if (log.source !== 'claude_code' || !sessions.has(log.claudeSessionId)) continue
    for (const e of log.timeline ?? []) if (e.requestId) transcribed.add(e.requestId)
  }
  if (transcribed.size === 0) return otelCards
  const drop = new Set(standIns.filter(c => (c.timeline ?? []).some(e => e.requestId && transcribed.has(e.requestId))))
  return drop.size === 0 ? otelCards : otelCards.filter(c => !drop.has(c))
}
