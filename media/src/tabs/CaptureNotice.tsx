import type { SessionSummaryCard } from '../types'
import { captureState, describeGap, gapShort } from '../captureGaps'
import { captureFilter } from '../state'

const WARN = 'var(--vscode-editorWarning-foreground,#cca700)'

/** A "P" beside the trace row's Source and From badges when the trace's record is damaged or cut
 *  short; nothing for a whole trace or one still running. */
export function CaptureBadge({ sess }: { sess: SessionSummaryCard }) {
  if (captureState(sess) !== 'partial') return null
  const detail = (sess.captureGaps ?? []).map(gapShort).join(', ')
  return (
    <span
      aria-label={`Partial capture: ${detail}`}
      title={`<b>Partial capture</b>&#10;${detail}. Its numbers are incomplete.`}
      data-tip-html
      style={`display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;font-size:var(--fs-xs);font-weight:700;border-radius:3px;border:1px solid ${WARN};color:${WARN};vertical-align:middle;cursor:default;margin-left:3px`}
    >P</span>
  )
}

/** The trace detail's note on what its record is missing, above the numbers it affects. */
export function CaptureNotice({ sess }: { sess: SessionSummaryCard }) {
  const state = captureState(sess)
  if (state === 'whole') return null
  if (state === 'running') {
    return (
      <div style="margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid var(--border);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
        <span style="color:var(--fg);font-weight:600">In progress</span>
        {': '}a step is still running, so these numbers will change when it finishes. If the agent was closed mid-step, this trace is marked partial once it has been quiet for 15 minutes.
      </div>
    )
  }
  const gaps = sess.captureGaps ?? []
  return (
    <div role="note" style={`margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid ${WARN};background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5`}>
      <span style={`color:${WARN};font-weight:600`}>Partial capture</span>
      {': '}this trace&apos;s record is incomplete, so treat its numbers as a floor, not a total.
      <ul style="margin:4px 0 0;padding-left:16px">
        {gaps.map(g => <li key={g.code}>{describeGap(g)}</li>)}
      </ul>
    </div>
  )
}

/** Above a view's totals and averages: how many traces in view are partially captured, and a way
 *  to leave them out of every number (the Capture filter). Nothing when none are. */
export function PartialCaptureSummary({ sessions }: { sessions: readonly SessionSummaryCard[] }) {
  const now = Date.now()
  const partial = sessions.filter(s => captureState(s, now) === 'partial').length
  if (partial === 0) return null
  return (
    <div role="note" data-testid="partial-capture-summary" style={`margin-bottom:10px;padding:6px 10px;border-radius:4px;border-left:3px solid ${WARN};background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5`}>
      <span style={`color:${WARN};font-weight:600`}>Partial capture</span>
      {': '}{partial.toLocaleString()} of {sessions.length.toLocaleString()} trace{sessions.length === 1 ? '' : 's'} in view {partial === 1 ? 'has' : 'have'} an incomplete record (the agent or app stopped mid-step, unreadable log lines, or calls without token counts). Totals and averages count only what was recorded.{' '}
      <button type="button" class="link-btn" onClick={() => { captureFilter.value = 'whole' }}>Leave them out</button>
    </div>
  )
}
