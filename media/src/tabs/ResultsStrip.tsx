/**
 * The Advisor's Results, one line at the top of Traces (the first screen): how the instruction
 * changes you applied are doing, measured before and after on your own traces, with a link to
 * Advisor › Results. Shown only once at least one applied change has a verdict, so a new user sees
 * nothing. Dismiss hides it until the summary changes (a new measurement, a new change).
 */
import { useEffect, useState } from 'preact/hooks'
import { changeVerdict, verdictSummary } from '../changeMeasures'
import { appliedSuggestions, measureApplied } from './Instructions'
import { currentWorkspace, goToAdvisor, sessionSummary, vscode } from '../state'
import { resultsRepos } from '../resultsRepos'

const DISMISS_KEY = 'traceroost.resultsStripDismissed'
const asked = new Set<string>()

function readDismissed(): string | null {
  try { return localStorage.getItem(DISMISS_KEY) } catch { return null }
}

export function ResultsStrip() {
  const current = currentWorkspace.value
  const workspaces = (sessionSummary.value?.sessions ?? []).map(s => s.workspace ?? '')
  const repoKey = resultsRepos(workspaces, current).join('\0')
  useEffect(() => {
    if (!vscode) return
    for (const ws of repoKey.split('\0')) {
      if (!ws || asked.has(ws)) continue
      asked.add(ws)
      vscode.postMessage({ type: 'getAppliedSuggestions', workspace: ws })
    }
  }, [repoKey])
  const [dismissed, setDismissed] = useState(readDismissed())

  const verdicts = appliedSuggestions.value.map(rec => changeVerdict(measureApplied(rec).measurement))
  if (!verdicts.some(v => v !== 'measuring')) return null
  const text = verdictSummary(verdicts)
  if (!text || text === dismissed) return null
  return (
    <div data-results-strip role="status" style="margin:0 0 8px 0;padding:7px 10px;border-radius:4px;border-left:3px solid var(--accent);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
      <span style="color:var(--fg);font-weight:600">Your applied instruction changes:</span> {text}{' '}
      <button type="button" class="link-btn" onClick={() => goToAdvisor('results')}>See results</button>
      {' · '}
      <button type="button" class="link-btn" onClick={() => {
        try { localStorage.setItem(DISMISS_KEY, text) } catch { /* not kept */ }
        setDismissed(text)
      }}>Dismiss</button>
    </div>
  )
}
