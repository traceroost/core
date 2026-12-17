// Mirrors src/captureGaps.ts's codes (the webview bundle can't import from src/), plus how the
// dashboard words them. src/test/media/captureGaps.test.ts checks the two lists match.
//
// A trace is partially captured when its own record is damaged or cut short. A trace that is
// still running has unfinished steps too, so unfinished steps alone count as "in progress" until
// the trace has been quiet for STILL_RUNNING_MS.

import type { SessionSummaryCard } from './types'

export type CaptureGapCode = 'unreadable_lines' | 'unfinished_steps' | 'missing_usage'

export interface CaptureGap {
  code: CaptureGapCode
  count: number
}

export const CAPTURE_GAP_CODES: readonly CaptureGapCode[] = ['unreadable_lines', 'unfinished_steps', 'missing_usage']

/** A trace whose last event is this recent may still be mid-step. Long enough for a slow tool
 *  (a test run, a build) to finish; short enough that a closed session shows up the same day. */
export const STILL_RUNNING_MS = 15 * 60 * 1000

export type CaptureState = 'whole' | 'running' | 'partial'

type Capture = Pick<SessionSummaryCard, 'captureGaps' | 'startTime' | 'durationMs'>

export function captureState(s: Capture, now = Date.now()): CaptureState {
  const gaps = s.captureGaps ?? []
  if (gaps.length === 0) return 'whole'
  const onlyUnfinished = gaps.every(g => g.code === 'unfinished_steps')
  if (onlyUnfinished) {
    const end = (Date.parse(s.startTime) || 0) + (s.durationMs || 0)
    if (end > 0 && now - end < STILL_RUNNING_MS) return 'running'
  }
  return 'partial'
}

export function isPartialCapture(s: Capture, now = Date.now()): boolean {
  return captureState(s, now) === 'partial'
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** One sentence per gap: what is missing, then which numbers it touches. */
export function describeGap(g: CaptureGap): string {
  switch (g.code) {
    case 'unreadable_lines':
      return `${plural(g.count, 'line', 'lines')} of the log could not be read (cut off mid-write or damaged). Anything they held is missing from every number here.`
    case 'unfinished_steps':
      return `${plural(g.count, 'step', 'steps')} started and never finished: the agent or the app stopped mid-step. Tokens, cost and duration stop where the record does.`
    case 'missing_usage':
      return `${plural(g.count, 'model call has', 'model calls have')} no token counts. Tokens and cost are lower bounds.`
  }
}

/** Short form for a tooltip or a list row. */
export function gapShort(g: CaptureGap): string {
  switch (g.code) {
    case 'unreadable_lines': return plural(g.count, 'unreadable line', 'unreadable lines')
    case 'unfinished_steps': return plural(g.count, 'unfinished step', 'unfinished steps')
    case 'missing_usage': return plural(g.count, 'call without tokens', 'calls without tokens')
  }
}

export type CaptureFilter = 'all' | 'whole' | 'partial'

export function matchesCaptureFilter(s: Capture, filter: CaptureFilter, now = Date.now()): boolean {
  if (filter === 'all') return true
  const partial = isPartialCapture(s, now)
  return filter === 'partial' ? partial : !partial
}
