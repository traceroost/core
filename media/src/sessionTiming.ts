// Mirrors src/sessionTiming.ts: where a trace's wall-clock time went. The webview bundle can't
// import from src/, so the split is computed here from the same timeline the Traces tab shows.
// src/test/media/sessionTiming.test.ts runs both copies on the same inputs, so they can't drift.
// `activeMs + waitMs + idleMs` always equals the trace's duration.

/** A gap between two events longer than this is idle time, not work. */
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
}

function ms(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/** Undefined when the trace has no duration or no timeline to split it by: that is "not
 *  reported", never "no waiting". */
export function computeTraceTiming(timeline: readonly TimingEntry[] | undefined, durationMs: number): TraceTiming | undefined {
  const total = ms(durationMs)
  if (total === 0 || !timeline || timeline.length === 0) return undefined

  const events: Array<{ start: number; end: number }> = []
  let waitSum = 0
  for (const e of timeline) {
    const start = Date.parse(e.timestamp)
    if (Number.isNaN(start)) continue
    const d = ms(e.durationMs)
    events.push({ start, end: start + d })
    if (e.type === 'user_input') waitSum += d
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
  return { activeMs: total - idleMs - waitMs, waitMs, idleMs }
}

/** `computeTraceTiming`'s split with the working time broken down by what the agent was doing.
 *  `modelMs + toolMs + betweenMs === activeMs`, so it refines the split Cloud receives and never
 *  disagrees with it. */
export interface TimingBreakdown extends TraceTiming {
  /** The model was generating (parallel calls are counted once). */
  modelMs: number
  /** Of modelMs, the time before the first token arrived, where the agent logged it. */
  ttftMs: number
  /** A tool was running (a permission prompt inside it is waitMs, not here). */
  toolMs: number
  /** Working time with neither a model call nor a tool open: the gaps between steps. */
  betweenMs: number
  /** Working time that can't be broken down, because the agent logged when its steps started but
   *  not how long they ran (Claude Code's local transcripts, for one). Without it that time would
   *  all land in betweenMs and read as "100% between steps". */
  unsplitMs: number
  /** False when the trace's model calls or tools carry no durations, so only working vs idle is
   *  known (and a permission prompt can't be told apart from work either). */
  stepsTimed: boolean
}

/** Seconds of the trace under each activity. Overlapping spans are counted once; where a tool,
 *  a model call and a permission prompt overlap, the prompt wins, then the tool, then the model. */
function activityMs(timeline: readonly TimingEntry[]): { model: number; tool: number } {
  const points: Array<{ t: number; kind: 0 | 1 | 2; d: 1 | -1 }> = []
  for (const e of timeline) {
    const start = Date.parse(e.timestamp)
    const d = ms(e.durationMs)
    if (Number.isNaN(start) || d === 0) continue
    const kind = e.type === 'user_input' ? 0 : e.type === 'tool' ? 1 : e.type === 'llm' ? 2 : -1
    if (kind === -1) continue
    points.push({ t: start, kind, d: 1 }, { t: start + d, kind, d: -1 })
  }
  points.sort((a, b) => a.t - b.t)
  const open = [0, 0, 0]
  let model = 0
  let tool = 0
  for (let i = 0; i < points.length - 1; i++) {
    open[points[i].kind] += points[i].d
    const len = points[i + 1].t - points[i].t
    if (len <= 0 || open[0] > 0) continue
    if (open[1] > 0) tool += len
    else if (open[2] > 0) model += len
  }
  return { model, tool }
}

/** Whether the trace's steps carry durations. Every kind of step that appears (model calls,
 *  tools) needs at least one timed entry: if only tools were timed, the untimed model calls would
 *  silently fall into the gaps between steps. */
function hasStepDurations(timeline: readonly TimingEntry[]): boolean {
  let llm = 0, llmTimed = 0, tool = 0, toolTimed = 0
  for (const e of timeline) {
    if (e.type === 'llm') { llm++; if (ms(e.durationMs) > 0) llmTimed++ }
    else if (e.type === 'tool') { tool++; if (ms(e.durationMs) > 0) toolTimed++ }
  }
  if (llm + tool === 0) return false
  return (llm === 0 || llmTimed > 0) && (tool === 0 || toolTimed > 0)
}

/** Undefined where `computeTraceTiming` is. `modelMs + toolMs + betweenMs + unsplitMs === activeMs`. */
export function computeBreakdown(timeline: readonly (TimingEntry & { ttft?: number })[] | undefined, durationMs: number): TimingBreakdown | undefined {
  const t = computeTraceTiming(timeline, durationMs)
  if (!t || !timeline) return undefined
  if (!hasStepDurations(timeline)) {
    return { ...t, modelMs: 0, ttftMs: 0, toolMs: 0, betweenMs: 0, unsplitMs: t.activeMs, stepsTimed: false }
  }
  const a = activityMs(timeline)
  const toolMs = Math.min(a.tool, t.activeMs)
  const modelMs = Math.min(a.model, t.activeMs - toolMs)
  let ttft = 0
  for (const e of timeline) if (e.type === 'llm') ttft += ms(e.ttft ?? 0)
  return { ...t, modelMs, ttftMs: Math.min(ttft, modelMs), toolMs, betweenMs: t.activeMs - toolMs - modelMs, unsplitMs: 0, stepsTimed: true }
}

export interface TimingTotals extends TimingBreakdown {
  totalMs: number
  /** Traces that had a timeline to split; the rest are left out, not counted as zero. */
  traces: number
  /** Of `traces`, those whose steps carry no durations (their working time is unsplitMs). */
  untimedTraces: number
}

/** Adds up the traces that could be split. Undefined when none could. */
export function sumBreakdown(parts: ReadonlyArray<TimingBreakdown | undefined>): TimingTotals | undefined {
  const sum = { activeMs: 0, waitMs: 0, idleMs: 0, modelMs: 0, ttftMs: 0, toolMs: 0, betweenMs: 0, unsplitMs: 0 }
  let traces = 0
  let untimedTraces = 0
  for (const p of parts) {
    if (!p) continue
    for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] += p[k]
    traces++
    if (!p.stepsTimed) untimedTraces++
  }
  if (traces === 0) return undefined
  return { ...sum, totalMs: sum.activeMs + sum.waitMs + sum.idleMs, traces, untimedTraces, stepsTimed: untimedTraces < traces }
}

export interface SlowStep {
  /** The tool's name, or "Model call". */
  name: string
  ms: number
}

/** The steps that took longest, largest first. Tool calls of one name are added together, so
 *  twelve quick `Read`s show as the `Read` total they are. */
export function slowestSteps(timeline: readonly (TimingEntry & { label?: string })[] | undefined, limit = 3): SlowStep[] {
  const byName = new Map<string, number>()
  for (const e of timeline ?? []) {
    const d = ms(e.durationMs)
    if (d === 0 || (e.type !== 'llm' && e.type !== 'tool')) continue
    const name = e.type === 'llm' ? 'Model call' : ((e.label ?? '').trim().split(/\s+/)[0] || 'Tool')
    byName.set(name, (byName.get(name) ?? 0) + d)
  }
  return [...byName.entries()].map(([name, d]) => ({ name, ms: d })).sort((a, b) => b.ms - a.ms).slice(0, limit)
}

/** Whole-number share of `totalMs`, 0 when there is nothing to divide. */
export function sharePct(partMs: number, totalMs: number): number {
  return totalMs > 0 ? Math.round((partMs / totalMs) * 100) : 0
}
