/**
 * Where a trace's wall-clock time went, as four numbers that add up to the trace's duration.
 *
 *   active_ms  the agent was working, or the gap between two events was short enough that the
 *              developer was plainly still in the loop
 *   wait_ms    blocked on a permission prompt (Claude Code's `blocked_on_user` span)
 *   idle_ms    gaps between two events longer than IDLE_GAP_MS: the session was open but nothing
 *              was happening (a lunch, a meeting, an overnight terminal)
 *   model_ms / tool_ms  how much of the trace the agent spent in model calls and in tool runs,
 *              only when the agent logged those durations
 *
 * `active_ms + wait_ms + idle_ms === duration_ms` always, so a lead never has to reconcile them.
 * `model_ms` and `tool_ms` are parts of the whole, not extra terms; parallel calls can overlap,
 * so each is capped at the duration.
 *
 * Pure: a timeline's type, timestamp and duration in, numbers out. Nothing here can hold text.
 */

/** A gap between two events longer than this is idle time, not work. Five minutes is also the
 *  default prompt-cache TTL, the point where a pause starts to cost the developer something. */
export const IDLE_GAP_MS = 5 * 60 * 1000

export interface TimingEntry {
  type: 'llm' | 'tool' | 'user_input' | 'background'
  timestamp: string
  durationMs: number
}

export interface TraceTiming {
  activeMs: number
  waitMs: number
  idleMs: number
  /** Absent when the agent logged no model-call durations (not reported, never zero). */
  modelMs?: number
  /** Absent when the agent logged no tool durations. */
  toolMs?: number
}

function ms(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/** Undefined when the trace has no duration or no timeline to split it by: that is "not
 *  reported", which the cloud must not read as "no waiting". */
export function computeTraceTiming(timeline: readonly TimingEntry[] | undefined, durationMs: number): TraceTiming | undefined {
  const total = ms(durationMs)
  if (total === 0 || !timeline || timeline.length === 0) return undefined

  const events: Array<{ start: number; end: number }> = []
  let modelSum = 0
  let toolSum = 0
  let waitSum = 0
  let hasModel = false
  let hasTool = false
  for (const e of timeline) {
    const start = Date.parse(e.timestamp)
    if (Number.isNaN(start)) continue
    const d = ms(e.durationMs)
    events.push({ start, end: start + d })
    if (e.type === 'llm' && d > 0) { modelSum += d; hasModel = true }
    else if (e.type === 'tool' && d > 0) { toolSum += d; hasTool = true }
    else if (e.type === 'user_input') waitSum += d
  }
  if (events.length === 0) return undefined

  events.sort((a, b) => a.start - b.start)
  let idle = 0
  let coveredTo = events[0].end
  for (let i = 1; i < events.length; i++) {
    const gap = events[i].start - coveredTo
    if (gap > IDLE_GAP_MS) idle += gap
    if (events[i].end > coveredTo) coveredTo = events[i].end
  }

  const idleMs = Math.min(idle, total)
  const waitMs = Math.min(waitSum, total - idleMs)
  const out: TraceTiming = { activeMs: total - idleMs - waitMs, waitMs, idleMs }
  if (hasModel) out.modelMs = Math.min(modelSum, total)
  // A permission prompt sits inside its tool's own span, so the tool's time already holds the wait.
  if (hasTool) out.toolMs = Math.min(Math.max(0, toolSum - waitMs), total)
  return out
}
