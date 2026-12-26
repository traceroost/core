/**
 * Cost per landed trace, by agent and by model: what the tokens cost for each piece of work that
 * reached git. The same figure TraceRoost Cloud shows a team ("Estimated cost per landed trace",
 * cloud lib/rollups/ratios.ts computeTeamRatios): all estimated cost in view divided by the traces
 * whose work was merged or committed. Cost per merged trace divides by merged alone.
 *
 * Every priced trace's cost counts, landed or not, because the traces that didn't land (questions,
 * abandoned work) are part of what each landed change cost. A trace whose model has no price is
 * left out of the cost and counted in `unpriced`. A trace whose outcome hasn't resolved yet isn't
 * landed, so the figure firms up as outcomes fill in (requestGitOutcomesFor).
 */
import { calcSessionCost } from './sessionMetrics'
import type { GitOutcome, SessionSummaryCard } from './types'

export interface LandedCostRow {
  key: string
  traces: number
  costUsd: number
  landed: number
  merged: number
  perLanded: number | null
  perMerged: number | null
}

export interface LandedCost {
  total: LandedCostRow
  byAgent: LandedCostRow[]
  byModel: LandedCostRow[]
  unpriced: number
}

function emptyRow(key: string): LandedCostRow {
  return { key, traces: 0, costUsd: 0, landed: 0, merged: 0, perLanded: null, perMerged: null }
}

function finish(row: LandedCostRow): LandedCostRow {
  row.perLanded = row.landed > 0 ? row.costUsd / row.landed : null
  row.perMerged = row.merged > 0 ? row.costUsd / row.merged : null
  return row
}

export function landedCost(
  sessions: SessionSummaryCard[],
  outcomes: Record<string, GitOutcome | null | undefined>,
): LandedCost {
  const total = emptyRow('all')
  const agents = new Map<string, LandedCostRow>()
  const models = new Map<string, LandedCostRow>()
  let unpriced = 0
  for (const s of sessions) {
    const cost = calcSessionCost(s)
    if (cost.modelUnknown && cost.totalUsd === 0) { unpriced++; continue }
    const overall = outcomes[s.sessionId]?.overall
    const merged = overall === 'merged'
    const landed = merged || overall === 'committed'
    const rows = [
      total,
      agents.get(s.source) ?? agents.set(s.source, emptyRow(s.source)).get(s.source)!,
      models.get(s.model || '') ?? models.set(s.model || '', emptyRow(s.model || '')).get(s.model || '')!,
    ]
    for (const r of rows) {
      r.traces++
      r.costUsd += cost.totalUsd
      if (landed) r.landed++
      if (merged) r.merged++
    }
  }
  // Most landed work first; a row with nothing landed sorts last, by cost.
  const order = (a: LandedCostRow, b: LandedCostRow) => (b.landed - a.landed) || (b.costUsd - a.costUsd)
  return {
    total: finish(total),
    byAgent: [...agents.values()].map(finish).sort(order),
    byModel: [...models.values()].map(finish).sort(order),
    unpriced,
  }
}
