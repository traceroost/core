import type { SessionSummaryCard, TimelineEntry, OneShotStats } from './types'
import { getAgentProfiles, resolveAgentProfile, type AgentThresholdProfiles } from './agentProfiles'
import { lookupRates, calcEntryCostUsd, calcSessionCostUsd, isPricedCallEntry, cacheWriteRateOf } from './pricing'

// Mirrors src/oneShotRate.ts — see there for why this metric exists and its honest limitations
// (edit-pass counting, not a correctness signal).
export const MIN_FILES_FOR_RATE = 2

export function oneShotRate(stats: Pick<OneShotStats, 'filesConsidered' | 'oneShotFiles'>): number | null {
  return stats.filesConsidered >= MIN_FILES_FOR_RATE ? stats.oneShotFiles / stats.filesConsidered : null
}

export function avgEditsPerFile(stats: Pick<OneShotStats, 'filesConsidered' | 'totalEdits'>): number | null {
  return stats.filesConsidered > 0 ? stats.totalEdits / stats.filesConsidered : null
}

export function fmtUsd(usd: number): string {
  if (usd === 0) return '$0.00'
  if (usd < 0.01) return '<$0.01'
  return '$' + usd.toFixed(2)
}

export { isPricedCallEntry }

export function calcEntryCost(entry: TimelineEntry, sessionModel: string): number {
  return calcEntryCostUsd(entry, sessionModel)
}

export interface SessionCost {
  totalUsd: number
  aiCredits: number     // totalUsd / 0.01 — Copilot's billing unit
  byTurn: number[]      // cumulative USD at each priced call entry (isPricedCallEntry)
  modelUnknown: boolean
}

export function calcSessionCost(session: SessionSummaryCard): SessionCost {
  const modelId = session.model || ''
  const rates = lookupRates(modelId)
  // Every entry carrying call tokens: a transcript's tool-calling responses are 'tool' entries.
  const callEntries = (session.timeline ?? []).filter(isPricedCallEntry)

  const distinctModels = new Set(callEntries.map(e => e.model).filter((m): m is string => Boolean(m)))
  const anyRateUnknown = distinctModels.size > 0
    ? [...distinctModels].some(m => !lookupRates(m))
    : !rates

  let cum = 0
  const byTurn = callEntries.map(entry => {
    cum += calcEntryCost(entry, modelId)
    return cum
  })

  // Same function the extension host stores cost_usd with (src/pricing.ts's copy of
  // calcSessionCostUsd): per-call pricing (long-context tier, per-entry model) whenever the
  // timeline has per-call tokens, flat aggregate pricing otherwise — so the dashboard, the
  // sidebar, and the stored session cost agree.
  const totalUsd = calcSessionCostUsd(session)

  return { totalUsd, aiCredits: totalUsd / 0.01, byTurn, modelUnknown: anyRateUnknown }
}

export interface PeakContextUsage {
  peakTokens: number
  contextWindowTokens: number
  percent: number
}

export interface IdenticalToolRepeat {
  key: string
  tool: string
  count: number
  display: string
}

export interface ErrorHealth {
  errorCount: number
  measuredSteps: number
  maxConsecutive: number
  trailingConsecutive: number
  failureRate: number
  recentErrors: string[]
}

// 'YYYY-MM-DD', UTC — matches the day-grouping convention used by the Cost tab's daily chart.
// Called per session on every chart redraw, where Date parsing + toISOString dominated; the same
// startTime strings recur on every redraw, so memoize (capped well above MAX_SESSIONS_TO_WEBVIEW).
// A missing or unparseable startTime buckets as 'unknown' (toISOString would throw on an Invalid
// Date and take every chart/total built on this down with it).
const dayKeyCache = new Map<string, string>()
export function dayKeyUtc(t: string | undefined): string {
  if (!t) return 'unknown'
  let key = dayKeyCache.get(t)
  if (key === undefined) {
    if (dayKeyCache.size >= 50_000) dayKeyCache.clear()
    const ms = Date.parse(t)
    key = Number.isNaN(ms) ? 'unknown' : new Date(ms).toISOString().slice(0, 10)
    dayKeyCache.set(t, key)
  }
  return key
}

export interface AgentDayCost {
  source: string
  input: number
  output: number
  cacheCreate: number
  cacheRead: number
  cost: number
  models: Set<string>
}

export interface DayCost {
  input: number
  output: number
  cacheCreate: number
  cacheRead: number
  cost: number
  agents: Map<string, AgentDayCost>
}

// Day → agent cost/token breakdown. The single source of truth for "daily cost" — the Analytics
// tab's cost table, the daily_cost alert, and anything else that needs a per-day total should
// build on this rather than re-deriving their own day-grouping and summing.
export function buildDailyCostMap(sessions: SessionSummaryCard[]): Map<string, DayCost> {
  const dayMap = new Map<string, DayCost>()
  for (const sess of sessions) {
    const day = dayKeyUtc(sess.startTime)
    const cost = calcSessionCost(sess).totalUsd
    if (!dayMap.has(day)) dayMap.set(day, { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, cost: 0, agents: new Map() })
    const de = dayMap.get(day)!
    de.input += sess.inputTokens; de.output += sess.outputTokens
    de.cacheCreate += sess.cacheCreateTokens ?? 0; de.cacheRead += sess.cacheReadTokens; de.cost += cost
    if (!de.agents.has(sess.source)) de.agents.set(sess.source, { source: sess.source, input: 0, output: 0, cacheCreate: 0, cacheRead: 0, cost: 0, models: new Set() })
    const ae = de.agents.get(sess.source)!
    ae.input += sess.inputTokens; ae.output += sess.outputTokens
    ae.cacheCreate += sess.cacheCreateTokens ?? 0; ae.cacheRead += sess.cacheReadTokens; ae.cost += cost
    if (sess.model) ae.models.add(sess.model)
  }
  return dayMap
}

// Estimated cost across sessions that started on the given UTC day key. Built on
// buildDailyCostMap, not a separate calculation.
export function getDailyCostUsd(sessions: SessionSummaryCard[], dayKey: string): number {
  return buildDailyCostMap(sessions).get(dayKey)?.cost ?? 0
}

export function sessionDisplayName(session: SessionSummaryCard): string {
  const req = (session.userRequest ?? '').trim()
  if (!req || req === '[trace in progress]') return '[trace in progress]'
  return req.length > 70 ? req.slice(0, 70) + '...' : req
}

export function getPeakContextUsage(session: SessionSummaryCard, profiles: AgentThresholdProfiles = getAgentProfiles()): PeakContextUsage {
  const llmInputs = (session.timeline ?? [])
    .filter(e => e.type === 'llm')
    .map(e => e.inputTokens ?? 0)
    .filter(n => n > 0)
  const fallback = session.totalLlmCalls > 0 ? Math.round((session.inputTokens ?? 0) / session.totalLlmCalls) : 0
  const peakTokens = llmInputs.length > 0 ? Math.max(...llmInputs) : fallback
  const contextWindowTokens = resolveAgentProfile(session.source, profiles).contextWindowTokens
  return {
    peakTokens,
    contextWindowTokens,
    percent: contextWindowTokens > 0 ? peakTokens / contextWindowTokens * 100 : 0,
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + stableJson(obj[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function normalizeToolInput(input: string | undefined): string {
  const raw = (input ?? '').trim()
  if (!raw) return ''
  try {
    return stableJson(JSON.parse(raw))
  } catch {
    return raw.replace(/\s+/g, ' ')
  }
}

function toolName(entry: TimelineEntry): string {
  return (entry.label ?? '').trim().split(/\s+/)[0] || 'tool'
}

function changesFiles(entry: TimelineEntry): boolean {
  if ((entry.editDetails ?? []).length > 0) return true
  const label = (entry.label ?? '').toLowerCase()
  if (/(apply_patch|replace_string|create_file|edit_notebook|write_file|str_replace|multi_edit)/.test(label)) return true
  if (!/(exec|shell|bash|command)/.test(label)) return false
  const input = (entry.toolInput ?? '').toLowerCase()
  return /(apply_patch|sed\s+-i|perl\s+-i|>\s*[\w./~-]|>>\s*[\w./~-]|\btee\b|\btouch\b|\bmv\b|\bcp\b|\brm\b|\bmkdir\b)/.test(input)
}

export function getIdenticalToolRepeat(session: SessionSummaryCard): IdenticalToolRepeat | null {
  const counts = new Map<string, IdenticalToolRepeat & { fileChangeGeneration: number }>()
  let best: IdenticalToolRepeat | null = null
  let fileChangeGeneration = 0
  for (const entry of session.timeline ?? []) {
    // Mirrors src/toolCallIdentity.ts's toolCallKey(): a call is identified by its tool and its
    // arguments. A bare tool-name label with no arguments and no result captured (every Claude
    // Code OTel span is labelled just `Bash`) has no identity and is never counted as a repeat.
    const label = (entry.label ?? '').trim()
    const normalizedInput = entry.type === 'tool' ? normalizeToolInput(entry.toolInput) : ''
    const identified = entry.type === 'tool' && label !== '' && (normalizedInput !== '' || /[\s:]/.test(label) || entry.fullResult !== undefined)
    if (identified) {
      const tool = toolName(entry)
      const key = tool + '\n' + (normalizedInput || label)
      const current = counts.get(key)
      const count = current && current.fileChangeGeneration === fileChangeGeneration ? current.count + 1 : 1
      counts.set(key, {
        key,
        tool,
        count,
        display: normalizedInput ? tool + ' ' + normalizedInput.slice(0, 90) : (entry.label ?? tool),
        fileChangeGeneration,
      })
      if (count > 1 && (!best || count > best.count)) {
        best = { key, tool, count, display: normalizedInput ? tool + ' ' + normalizedInput.slice(0, 90) : (entry.label ?? tool) }
      }
    }
    if (changesFiles(entry)) {
      fileChangeGeneration++
    }
  }
  return best
}

export function getErrorHealth(session: SessionSummaryCard): ErrorHealth {
  const measured = (session.timeline ?? []).filter(e => e.type === 'llm' || e.type === 'tool')
  let maxConsecutive = 0
  let current = 0
  let errorCount = 0
  const recentErrors: string[] = []
  for (const entry of measured) {
    if (entry.isError) {
      errorCount++
      current++
      maxConsecutive = Math.max(maxConsecutive, current)
      const msg = entry.errorMessage || entry.label
      if (msg) recentErrors.push(msg.slice(0, 140))
    } else {
      current = 0
    }
  }
  const fallbackErrors = Math.max(errorCount, session.errors ?? 0)
  const measuredSteps = measured.length || ((session.totalLlmCalls ?? 0) + (session.totalToolCalls ?? 0))
  return {
    errorCount: fallbackErrors,
    measuredSteps,
    maxConsecutive,
    trailingConsecutive: current,
    failureRate: measuredSteps > 0 ? fallbackErrors / measuredSteps : 0,
    recentErrors: recentErrors.slice(-3),
  }
}

export function getActiveComputeMs(session: SessionSummaryCard): number {
  return (session.timeline ?? [])
    .filter(e => e.type === 'llm' || e.type === 'tool')
    .reduce((sum, entry) => sum + Math.max(entry.durationMs ?? 0, 0), 0)
}

export interface CostSplitPart { key: 'input' | 'cacheRead' | 'cacheWrite' | 'output'; label: string; usd: number; share: number }

/**
 * Where a trace's cost went: new (uncached) input, cache reads, cache writes and output. Each
 * part is priced at the session model's flat rates, then the four are scaled so they add up to
 * `totalUsd` (calcSessionCost's figure, which prices call by call), so the split always sums to
 * the cost shown. Empty when the model has no rates or there is nothing to split.
 */
export function costSplit(sess: Pick<SessionSummaryCard, 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreateTokens'>, totalUsd: number): CostSplitPart[] {
  const rates = lookupRates(sess.model || '')
  if (!rates || !(totalUsd > 0)) return []
  const cacheRead = Math.max(0, sess.cacheReadTokens)
  const cacheWrite = Math.max(0, sess.cacheCreateTokens ?? 0)
  const input = Math.max(0, sess.inputTokens - cacheRead - cacheWrite)
  const raw = [
    { key: 'input' as const,      label: 'New input',    usd: input / 1e6 * rates.inputPerMTok },
    { key: 'cacheRead' as const,  label: 'Cache reads',  usd: cacheRead / 1e6 * rates.cacheReadPerMTok },
    { key: 'cacheWrite' as const, label: 'Cache writes', usd: cacheWrite / 1e6 * cacheWriteRateOf(rates) },
    { key: 'output' as const,     label: 'Output',       usd: Math.max(0, sess.outputTokens) / 1e6 * rates.outputPerMTok },
  ]
  const sum = raw.reduce((n, p) => n + p.usd, 0)
  if (!(sum > 0)) return []
  return raw.map(p => ({ ...p, usd: p.usd / sum * totalUsd, share: p.usd / sum }))
}
