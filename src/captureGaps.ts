/**
 * Partial capture: a trace whose own record is damaged or cut short, so its numbers are not the
 * whole story. Every agent writes its log as pairs (a tool call and its result, a turn's start and
 * its end), so the same few checks work across them:
 *
 *   unreadable_lines  lines in the trace that don't parse: a write cut off when the agent or the
 *                     machine stopped, or a damaged file. Whatever they held is missing.
 *   unfinished_steps  steps that started and never finished: a tool call with no result, a model
 *                     reply that never completed, a turn with no end. The agent (or the app, or
 *                     the machine) stopped mid-step. While a trace is still running this is normal,
 *                     so the dashboard shows it as in progress until the trace has gone quiet.
 *   missing_usage     model calls with no token counts: tokens and cost are lower bounds.
 *
 * What a source never records at all (Claude Code's transcripts have no step durations, Copilot
 * Chat no input tokens) is not damage and is not listed here: every trace from that source would
 * carry it. The stats that need such data handle it themselves (sessionTiming.ts and the
 * dashboard's "Log-only trace" note).
 *
 * An interruption the agent recorded (Claude Code's "[Request interrupted by user]", Codex's
 * turn_aborted) is an outcome, not a gap: the record says what happened.
 *
 * Privacy: codes and counts only. Nothing here holds text from the log.
 */

export type CaptureGapCode = 'unreadable_lines' | 'unfinished_steps' | 'missing_usage'

export interface CaptureGap {
  code: CaptureGapCode
  /** How many lines, steps or calls. */
  count: number
}

export const CAPTURE_GAP_CODES: readonly CaptureGapCode[] = ['unreadable_lines', 'unfinished_steps', 'missing_usage']

/** Collects one trace's gaps while its parser walks the log. Step ids only need to be unique
 *  within the trace. */
export class CaptureTracker {
  private unreadable = 0
  private readonly open = new Set<string>()
  private openCount = 0
  private noUsage = 0

  /** A non-empty line that didn't parse. */
  unreadableLine(): void { this.unreadable++ }

  /** A step began (tool call, turn, model call). */
  started(id: string): void { this.open.add(id) }

  /** A step's end was recorded. An end with no start (its start fell in an earlier trace) is fine. */
  finished(id: string): void { this.open.delete(id) }

  /** A step with no id that is known to be unfinished (a model reply whose final line has no
   *  stop reason). */
  unfinished(n = 1): void { this.openCount += n }

  /** A model call recorded with no token counts. */
  missingUsage(n = 1): void { this.noUsage += n }

  gaps(): CaptureGap[] {
    const out: CaptureGap[] = []
    if (this.unreadable > 0) out.push({ code: 'unreadable_lines', count: this.unreadable })
    const unfinished = this.open.size + this.openCount
    if (unfinished > 0) out.push({ code: 'unfinished_steps', count: unfinished })
    if (this.noUsage > 0) out.push({ code: 'missing_usage', count: this.noUsage })
    return out
  }
}

/** Sets `captureGaps` on a card when there are any, and clears it when there are none (a trace
 *  read again after it finished loses the gaps it had while running). */
export function applyCaptureGaps(card: { captureGaps?: CaptureGap[] }, gaps: CaptureGap[]): void {
  if (gaps.length > 0) card.captureGaps = gaps
  else delete card.captureGaps
}

/** Parses a stored `capture_gaps` column back into gaps, dropping anything it doesn't know. */
export function readCaptureGaps(raw: unknown): CaptureGap[] | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  let v: unknown
  try { v = JSON.parse(raw) } catch { return undefined }
  if (!Array.isArray(v)) return undefined
  const out: CaptureGap[] = []
  for (const g of v) {
    if (typeof g !== 'object' || g === null) continue
    const code = (g as Record<string, unknown>)['code']
    const count = Number((g as Record<string, unknown>)['count'])
    if (CAPTURE_GAP_CODES.includes(code as CaptureGapCode) && Number.isFinite(count) && count > 0) {
      out.push({ code: code as CaptureGapCode, count: Math.round(count) })
    }
  }
  return out.length > 0 ? out : undefined
}

type Entry = Record<string, unknown>
const isEntry = (v: unknown): v is Entry => typeof v === 'object' && v !== null

/** A Claude Code transcript turn's gaps, from its own lines (`parsed[i]` undefined where
 *  `lines[i]` didn't parse). Subagent transcripts are left out: their pairs live in their own file.
 *
 *  - unreadable: non-empty lines that didn't parse
 *  - unfinished: tool_use blocks with no tool_result in the turn, plus a model reply whose last
 *    line has no stop_reason (Claude Code writes a reply as one line per content block; only the
 *    reply's last line carries the stop reason, so the reply is judged by that line). The stop
 *    reason is only judged when `writesStopReason`: the file has one somewhere, so this Claude
 *    Code version records them (see claudeWritesStopReason).
 *  - missing usage: replies none of whose lines carry usage
 *  Claude Code's own error lines (model `<synthetic>`) are not model calls and are skipped. */
export function claudeTurnGaps(lines: readonly string[], parsed: readonly unknown[], writesStopReason: boolean): CaptureGap[] {
  const t = new CaptureTracker()
  const replies = new Map<string, { last: Entry; usage: boolean }>()
  for (let i = 0; i < parsed.length; i++) {
    const e = parsed[i]
    if (!isEntry(e)) {
      if ((lines[i] ?? '').trim()) t.unreadableLine()
      continue
    }
    const msg = isEntry(e['message']) ? e['message'] : undefined
    const content = msg?.['content']
    if (e['type'] === 'assistant' && msg && msg['model'] !== '<synthetic>') {
      const id = typeof msg['id'] === 'string' && msg['id'] ? msg['id'] : `line-${i}`
      const prev = replies.get(id)
      replies.set(id, { last: msg, usage: (prev?.usage ?? false) || isEntry(msg['usage']) })
      if (Array.isArray(content)) {
        for (const b of content) if (isEntry(b) && b['type'] === 'tool_use' && typeof b['id'] === 'string') t.started(b['id'])
      }
    } else if (e['type'] === 'user' && Array.isArray(content)) {
      for (const b of content) if (isEntry(b) && b['type'] === 'tool_result' && typeof b['tool_use_id'] === 'string') t.finished(b['tool_use_id'])
    }
  }
  for (const r of replies.values()) {
    if (!r.usage) t.missingUsage()
    // A reply that called tools is judged by its tool results instead (its stop_reason is
    // tool_use, and an open call is already counted).
    const calledTools = Array.isArray(r.last['content']) && (r.last['content'] as unknown[]).some(b => isEntry(b) && b['type'] === 'tool_use')
    if (writesStopReason && !calledTools && (r.last['stop_reason'] === null || r.last['stop_reason'] === undefined)) t.unfinished()
  }
  return t.gaps()
}

/** Whether a Claude Code transcript records stop reasons at all: any assistant line with one. A
 *  version that leaves every line's stop_reason null can't say a reply was cut off. */
export function claudeWritesStopReason(parsed: readonly unknown[]): boolean {
  return parsed.some(e => isEntry(e) && e['type'] === 'assistant' && isEntry(e['message']) && typeof e['message']['stop_reason'] === 'string')
}

/** A Codex rollout turn's gaps, from its own lines.
 *  - unfinished: a task_started with no task_complete or turn_aborted; a function_call or
 *    custom_tool_call with no output for its call_id
 *  - missing usage: a turn that completed with no token_count event */
export function codexTurnGaps(lines: readonly string[]): CaptureGap[] {
  const t = new CaptureTracker()
  let started = false, ended = false, tokenCounts = 0, completed = false
  for (const line of lines) {
    if (!line.trim()) continue
    let e: unknown
    try { e = JSON.parse(line) } catch { t.unreadableLine(); continue }
    if (!isEntry(e)) continue
    const p = isEntry(e['payload']) ? e['payload'] : undefined
    const kind = p?.['type']
    if (e['type'] === 'event_msg') {
      if (kind === 'task_started') started = true
      else if (kind === 'task_complete') { ended = true; completed = true }
      else if (kind === 'turn_aborted') ended = true
      else if (kind === 'token_count' && isEntry(p?.['info'])) tokenCounts++
    } else if (e['type'] === 'response_item' && p) {
      const callId = typeof p['call_id'] === 'string' ? p['call_id'] : ''
      if (!callId) continue
      if (kind === 'function_call' || kind === 'custom_tool_call' || kind === 'local_shell_call') t.started(callId)
      else if (kind === 'function_call_output' || kind === 'custom_tool_call_output' || kind === 'local_shell_call_output') t.finished(callId)
    }
  }
  if (started && !ended) t.unfinished()
  if (completed && tokenCounts === 0) t.missingUsage()
  return t.gaps()
}

/** Which trace's tracker each open step belongs to, across a whole log file: a step can end in a
 *  later trace than it started in (a prompt queued while the turn was still running opens a new
 *  trace before the turn's end is logged), and its end still closes it where it started. */
export class CaptureLedger {
  private readonly owner = new Map<string, CaptureTracker>()
  started(id: string, t: CaptureTracker): void { this.owner.set(id, t); t.started(id) }
  finished(id: string): void {
    const t = this.owner.get(id)
    if (!t) return
    t.finished(id)
    this.owner.delete(id)
  }
}

/** Copilot CLI, fed by the reader as it walks events.jsonl with the current trace's tracker.
 *  assistant.turn_start / turn_end and tool.execution_start / complete are paired by their ids
 *  (turn ids restart at 0 each prompt, so a start replaces the previous holder of its id). */
export function copilotEventGaps(ledger: CaptureLedger, t: CaptureTracker, type: string, data: Entry | undefined): void {
  if (!data) return
  if (type === 'assistant.turn_start' && typeof data['turnId'] === 'string') ledger.started(`turn:${data['turnId']}`, t)
  else if (type === 'assistant.turn_end' && typeof data['turnId'] === 'string') ledger.finished(`turn:${data['turnId']}`)
  else if (type === 'tool.execution_start' && typeof data['toolCallId'] === 'string') ledger.started(`tool:${data['toolCallId']}`, t)
  else if (type === 'tool.execution_complete' && typeof data['toolCallId'] === 'string') ledger.finished(`tool:${data['toolCallId']}`)
}

/** An OpenCode turn's gaps, from its messages as openCodeDb.ts reads them.
 *  - unfinished: an assistant message with no completed time; a tool part still `pending` or
 *    `running`
 *  - missing usage: an assistant message with no token counts, when others in the turn have them
 *    (an older database that records only session totals has none on any message: not damage) */
export function openCodeTurnGaps(messages: ReadonlyArray<{ role: string; completed: number; hasTokens: boolean; tools: ReadonlyArray<{ status: string | null }> }>): CaptureGap[] {
  const t = new CaptureTracker()
  const assistant = messages.filter(m => m.role === 'assistant')
  const anyTokens = assistant.some(m => m.hasTokens)
  for (const m of assistant) {
    if (!(m.completed > 0)) t.unfinished()
    if (anyTokens && !m.hasTokens) t.missingUsage()
    for (const tool of m.tools) if (tool.status === 'pending' || tool.status === 'running') t.unfinished()
  }
  return t.gaps()
}
