/**
 * The week at a glance (weekGlance.ts), one line at the top of Traces: the first number a new user
 * sees once their agents' history has loaded, and a reminder for everyone else of where the week's
 * spend stands. Links to Analytics › Cost for the chart and the per-agent split. Hide keeps it
 * away until the next week starts (Monday, UTC).
 */
import { useState } from 'preact/hooks'
import { weekGlance, weekGlanceDetail } from '../weekGlance'
import { fmtUsd } from '../sessionMetrics'
import { goToAnalytics, lifetimeStats, sessionSummary } from '../state'

const HIDE_KEY = 'traceroost.weekGlanceHidden'

/** The Monday (UTC) that starts the current week, as YYYY-MM-DD: what Hide is remembered against. */
function weekKey(now: number): string {
  const d = new Date(now)
  const back = (d.getUTCDay() + 6) % 7
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10)
}

function readHidden(): string | null {
  try { return localStorage.getItem(HIDE_KEY) } catch { return null }
}

export function WeekGlanceStrip() {
  const [hidden, setHidden] = useState(readHidden())
  const now = Date.now()
  const key = weekKey(now)
  if (hidden === key) return null
  const sessions = sessionSummary.value?.sessions ?? []
  const lifetime = lifetimeStats.value
  const everything = lifetime !== null && sessions.length >= lifetime.totalSessions
  const glance = weekGlance(sessions, everything, now)
  if (!glance) return null
  return (
    <div data-week-glance role="status" style="margin:0 0 8px 0;padding:7px 10px;border-radius:4px;border-left:3px solid var(--accent);background:var(--hover);font-size:var(--fs-sm);color:var(--fg);line-height:1.5">
      {/* The week's cost is the headline: the largest number on the screen, in the normal text colour. */}
      Your agents this week: <strong class="week-glance-cost">{fmtUsd(glance.cost)}</strong>{weekGlanceDetail(glance, fmtUsd)}{' '}
      <button type="button" class="link-btn" onClick={() => goToAnalytics('cost')}>See where it went</button>
      {' · '}
      <button type="button" class="link-btn" onClick={() => {
        try { localStorage.setItem(HIDE_KEY, key) } catch { /* not kept */ }
        setHidden(key)
      }}>Hide this week</button>
    </div>
  )
}
