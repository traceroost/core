// The waterfall's time axis. A trace left open for hours has a few minutes of work at each end and
// a long stretch of nothing between, so a linear axis squeezes every step into a sliver at the
// edges. Here any stretch longer than IDLE_GAP_MS with no step running (the same rule
// sessionTiming uses for idle time) is collapsed to a narrow band, and the active time shares the
// rest of the width in proportion. With no such stretch the axis is linear, as before.

import { IDLE_GAP_MS } from './sessionTiming'

/** Width, in percent of the bar area, of one collapsed stretch. */
const GAP_PCT = 4
/** All collapsed stretches together never take more than this, however many there are. */
const MAX_GAPS_PCT = 24

export interface AxisGap {
  /** Milliseconds from the trace's start. */
  startMs: number
  endMs: number
  /** Where the band sits, in percent of the bar area. */
  fromPct: number
  toPct: number
}

export interface WaterfallAxis {
  durationMs: number
  gaps: AxisGap[]
  /** Percent of the bar area at `ms` from the trace's start, 0 to 100. */
  x(ms: number): number
  /** The moment shown at `pct` percent of the bar area (inside a band, a point in its stretch). */
  msAt(pct: number): number
}

interface Segment { startMs: number; endMs: number; fromPct: number; toPct: number }

export function buildWaterfallAxis(
  steps: ReadonlyArray<{ offsetMs: number; durationMs: number }>,
  durationMs: number,
): WaterfallAxis {
  const total = durationMs > 0 ? durationMs : 1

  // Stretches with no step running, longer than the idle threshold, including before the first
  // step and after the last one.
  const spans = steps
    .map(s => ({ start: clamp(s.offsetMs, 0, total), end: clamp(s.offsetMs + Math.max(s.durationMs, 0), 0, total) }))
    .sort((a, b) => a.start - b.start)
  const idle: Array<{ startMs: number; endMs: number }> = []
  let covered = 0
  for (const s of spans) {
    if (s.start - covered > IDLE_GAP_MS) idle.push({ startMs: covered, endMs: s.start })
    if (s.end > covered) covered = s.end
  }
  if (spans.length > 0 && total - covered > IDLE_GAP_MS) idle.push({ startMs: covered, endMs: total })

  if (idle.length === 0) {
    return {
      durationMs: total,
      gaps: [],
      x: ms => clamp(ms / total, 0, 1) * 100,
      msAt: pct => clamp(pct, 0, 100) / 100 * total,
    }
  }

  const idleMs = idle.reduce((sum, g) => sum + g.endMs - g.startMs, 0)
  const activeMs = total - idleMs
  const gapPct = activeMs > 0 ? Math.min(GAP_PCT, MAX_GAPS_PCT / idle.length) : 100 / idle.length
  const activePct = 100 - gapPct * idle.length

  const segments: Segment[] = []
  const gaps: AxisGap[] = []
  let ms = 0
  let pct = 0
  const pushActive = (endMs: number) => {
    if (endMs <= ms) return
    const w = activeMs > 0 ? (endMs - ms) / activeMs * activePct : 0
    segments.push({ startMs: ms, endMs, fromPct: pct, toPct: pct + w })
    ms = endMs
    pct += w
  }
  for (const g of idle) {
    pushActive(g.startMs)
    const band = { startMs: g.startMs, endMs: g.endMs, fromPct: pct, toPct: pct + gapPct }
    segments.push(band)
    gaps.push(band)
    ms = g.endMs
    pct += gapPct
  }
  pushActive(total)

  return {
    durationMs: total,
    gaps,
    x: at => {
      const t = clamp(at, 0, total)
      const seg = segments.find(s => t <= s.endMs) ?? segments[segments.length - 1]
      const len = seg.endMs - seg.startMs
      return len > 0 ? seg.fromPct + (t - seg.startMs) / len * (seg.toPct - seg.fromPct) : seg.fromPct
    },
    msAt: at => {
      const p = clamp(at, 0, 100)
      const seg = segments.find(s => p <= s.toPct) ?? segments[segments.length - 1]
      const w = seg.toPct - seg.fromPct
      return w > 0 ? seg.startMs + (p - seg.fromPct) / w * (seg.endMs - seg.startMs) : seg.startMs
    },
  }
}

/** The ruler's labels: six evenly spaced moments, minus any that would sit on or crowd a band
 *  (each band carries its own label, the length of the stretch it stands for). */
export function rulerTicks(axis: WaterfallAxis): number[] {
  const CLEAR = 7
  return [0, 20, 40, 60, 80, 100].filter(p =>
    !axis.gaps.some(g => p > g.fromPct - CLEAR && p < g.toPct + CLEAR),
  )
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : lo
}
