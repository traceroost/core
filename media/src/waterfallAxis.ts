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

/** A collapsed stretch's label: how much time the band skips, short enough to fit over it. */
export function formatGap(ms: number): string {
  const min = ms / 60_000
  if (min < 60) return '+' + Math.round(min) + 'm'
  const h = min / 60
  if (h < 10) return '+' + h.toFixed(1).replace(/\.0$/, '') + 'h'
  if (h < 48) return '+' + Math.round(h) + 'h'
  return '+' + Math.round(h / 24) + 'd'
}

export interface RulerLabel {
  /** Percent of the bar area the label is anchored at. */
  pct: number
  text: string
  /** 'tick': elapsed time since the trace started. 'gap': the length of the stretch a band skips. */
  kind: 'tick' | 'gap'
  align: 'start' | 'center' | 'end'
  gap?: AxisGap
}

/**
 * The ruler's labels for a bar area `widthPx` wide, none touching another. They are placed in
 * order of importance and any that would touch one already placed is left out: the trace's start
 * and end, then each band's label (longest stretch first). Evenly spaced elapsed-time ticks fill
 * in only when there is no band: on a compressed axis they land on arbitrary times and, beside a
 * band's "+3h", read as clutter. Widths are estimated from the text at `charPx` per character; the
 * start and end keep a wider berth from a band's label so the two never read as one.
 */
export function layoutRuler(axis: WaterfallAxis, widthPx: number, formatTick: (ms: number) => string, charPx = 6.5, padPx = 10, tickGapPadPx = 36): RulerLabel[] {
  const candidates: RulerLabel[] = [
    { pct: 0, text: '0s', kind: 'tick', align: 'start' },
    { pct: 100, text: formatTick(axis.durationMs), kind: 'tick', align: 'end' },
    ...[...axis.gaps]
      .sort((a, b) => (b.endMs - b.startMs) - (a.endMs - a.startMs))
      .map((g): RulerLabel => ({ pct: (g.fromPct + g.toPct) / 2, text: formatGap(g.endMs - g.startMs), kind: 'gap', align: 'center', gap: g })),
    ...(axis.gaps.length > 0 ? [] : [20, 40, 60, 80])
      .map((p): RulerLabel => ({ pct: p, text: formatTick(axis.msAt(p)), kind: 'tick', align: 'center' })),
  ]
  const placed: Array<{ label: RulerLabel; from: number; to: number }> = []
  for (const label of candidates) {
    const w = label.text.length * charPx
    const x = label.pct / 100 * widthPx
    const from = label.align === 'start' ? x : label.align === 'end' ? x - w : x - w / 2
    const to = from + w
    if (from < -1 || to > widthPx + 1) continue
    if (placed.some(p => {
      const pad = p.label.kind !== label.kind ? tickGapPadPx : padPx
      return from < p.to + pad && to > p.from - pad
    })) continue
    placed.push({ label, from, to })
  }
  return placed.map(p => p.label).sort((a, b) => a.pct - b.pct)
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : lo
}
