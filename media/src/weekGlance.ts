/**
 * The week at a glance, one line at the top of Traces (the first screen): what the agents cost on
 * this machine over the last 7 days, how that compares with the 7 days before, and the model most
 * of it went to. It is the first number a new user sees once history has loaded from the agents'
 * log files, before they have picked a filter or opened Analytics.
 *
 * Independent of the filters on purpose (they change what the table shows, not what the week
 * cost), and as careful as Analytics' headline about what is loaded: the dashboard holds the
 * newest N traces, so a window older than the oldest loaded trace would be undercounted. The
 * comparison is left out when the loaded traces don't reach back over the previous week, and the
 * whole line when they don't reach back over this one. A wrong number is worse than none.
 */

import { calcSessionCost } from './sessionMetrics'
import { describeChange } from './costTrend'
import type { SessionSummaryCard } from './types'

const DAY_MS = 86_400_000
export const GLANCE_DAYS = 7

export interface WeekGlance {
  /** Estimated cost of the priced traces in the last 7 days. */
  cost: number
  /** Every trace in the last 7 days, priced or not. */
  traces: number
  /** "up 18%", "down 4%", "about the same"; null when the week before can't be compared. */
  change: string | null
  /** The week before's estimated cost, when it can be compared. */
  previousCost: number | null
  /** The model with the largest share of this week's cost, when it has at least half of it. */
  topModel: { model: string; share: number } | null
}

/**
 * Null when there is nothing honest to say: no priced trace in the last 7 days, or the loaded
 * traces don't cover the whole week. `everythingLoaded` is true when the dashboard holds every
 * trace on record (lifetime count reached), so a short history is complete, not cut off.
 */
export function weekGlance(
  sessions: SessionSummaryCard[],
  everythingLoaded: boolean,
  now: number = Date.now(),
): WeekGlance | null {
  const weekStart = now - GLANCE_DAYS * DAY_MS
  const prevStart = weekStart - GLANCE_DAYS * DAY_MS
  let oldest = Infinity
  let cost = 0, priced = 0, traces = 0, previousCost = 0
  const byModel = new Map<string, number>()
  for (const s of sessions) {
    const ms = s.startTime ? Date.parse(s.startTime) : NaN
    if (!Number.isFinite(ms)) continue
    if (ms < oldest) oldest = ms
    if (ms > now || ms < prevStart) continue
    const c = calcSessionCost(s)
    if (ms >= weekStart) {
      traces++
      if (c.modelUnknown) continue
      priced++
      cost += c.totalUsd
      const model = s.model || ''
      if (model) byModel.set(model, (byModel.get(model) ?? 0) + c.totalUsd)
    } else if (!c.modelUnknown) {
      previousCost += c.totalUsd
    }
  }
  if (priced === 0 || cost <= 0) return null
  if (!everythingLoaded && !(oldest <= weekStart)) return null
  const comparable = everythingLoaded || oldest <= prevStart
  const change = comparable ? describeChange(cost, previousCost) : null
  let topModel: WeekGlance['topModel'] = null
  for (const [model, usd] of byModel) {
    const share = usd / cost
    if (share >= 0.5 && (!topModel || share > topModel.share)) topModel = { model, share }
  }
  return { cost, traces, change, previousCost: change ? previousCost : null, topModel }
}

/**
 * The line itself, e.g. "$42.10 over the last 7 days across 86 traces, up 18% from the 7 days
 * before ($35.70). 64% of it on claude-sonnet-4-5."
 */
export function weekGlanceText(g: WeekGlance, fmt: (usd: number) => string): string {
  return `${fmt(g.cost)}${weekGlanceDetail(g, fmt)}`
}

/** Everything after the week's cost, so the strip can show the cost itself as its headline. */
export function weekGlanceDetail(g: WeekGlance, fmt: (usd: number) => string): string {
  const head = ` over the last ${GLANCE_DAYS} days across ${g.traces} trace${g.traces === 1 ? '' : 's'}`
  const vs = g.change && g.previousCost !== null
    ? g.change === 'about the same'
      ? `, about the same as the ${GLANCE_DAYS} days before (${fmt(g.previousCost)})`
      : `, ${g.change} from the ${GLANCE_DAYS} days before (${fmt(g.previousCost)})`
    : ''
  const top = g.topModel ? ` ${Math.round(g.topModel.share * 100)}% of it on ${g.topModel.model}.` : ''
  return `${head}${vs}.${top}`
}
