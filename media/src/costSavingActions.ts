/**
 * Pulls together the signals TraceRoost already computes — loop-signal actions, hot-file
 * instruction suggestions, and cache hit rate — into one ranked "how to save money" list, instead
 * of leaving them scattered across Patterns/Insights/Instructions with no single place that says
 * "do these things, in this order, to spend less." Pure aggregation over already-computed
 * `SessionSummaryCard[]`; each session's `loopSignals` already carry host-computed
 * `patternName`/`action`/`evidence` text (see src/loopDetector.ts's PATTERN_NAMES/
 * LOOP_SIGNAL_ACTIONS), so this doesn't need its own copy of that taxonomy.
 *
 * This is the "what would I do about it" half of the loop signals turned into product surface:
 * every item here cites the signal it's built from, not a new one, so the list can never claim a
 * saving the signals don't already evidence.
 */

import type { SessionSummaryCard, LoopSignalType } from './types'
import { providerOfSource, weeklyPointsFor, type PlanUsageSnapshot } from './planUsage'
import { unusedSkills, UNUSED_SKILL_WINDOW_DAYS, UNUSED_SKILL_HIGH_SHARE, UNUSED_SKILL_MEDIUM_SHARE } from './skills'
import { mcpServerUsage, unusedMcpServers, UNUSED_MCP_WINDOW_DAYS, type McpServerRef } from './mcpUsage'

export type CostSavingActionKind = 'cache_rate' | 'loop_signal' | 'hot_file' | 'unused_skills' | 'unused_mcp'

export interface CostSavingAction {
  id: string
  kind: CostSavingActionKind
  title: string
  evidence: string
  action: string
  affectedSessions: number
  /** The traces this action is built from — what the Advisor's "Show N traces" opens. */
  sessionIds: string[]
  priority: 'high' | 'medium' | 'low'
  /** Only set for kind 'loop_signal' — which pattern this is, so callers can draw the exact same
   *  glyph the traces table's Signals column uses for it (see ../signalIcons.ts). */
  loopSignalType?: LoopSignalType
  /** Only set for kind 'loop_signal' — worst severity seen across occurrences, same escalation
   *  rule as Sessions.tsx's SignalsCell (any 'critical' occurrence wins). */
  loopSignalSeverity?: 'warning' | 'critical'
  /** Estimated avoidable cost across the sessions in view, where the signal can price it. */
  estimatedUsd?: number
  /** The same waste in points of the weekly plan limit, summed over subscription sessions only
   *  (see media/src/planUsage.ts). Set only when there's enough history to convert. */
  limitPts?: number
}

const CACHE_RATE_LOW_THRESHOLD = 0.6
const HOT_FILE_THRESHOLD = 0.4

function aggregateCacheHitRate(sessions: SessionSummaryCard[]): CostSavingAction | null {
  // Only sessions that report any cache activity: a source that never reports caching (Cursor,
  // Copilot CLI/Chat) reads as a 0% hit rate, which is "no data", not "poor caching" — averaging it
  // in would drag the figure down and raise this action for nothing (same floor idea as the
  // low_cache_hit_ratio signal).
  const withCalls = sessions.filter(s => s.totalLlmCalls > 0 && (s.cacheReadTokens + (s.cacheCreateTokens ?? 0)) > 0)
  if (withCalls.length < 3) return null
  const avg = withCalls.reduce((sum, s) => sum + s.cacheHitRate, 0) / withCalls.length
  if (avg >= CACHE_RATE_LOW_THRESHOLD) return null
  return {
    id: 'cache_rate',
    kind: 'cache_rate',
    title: `Prompt cache hit rate is ${Math.round(avg * 100)}%`,
    evidence: `Average across ${withCalls.length} trace${withCalls.length === 1 ? '' : 's'} in view that report prompt caching. Cached tokens cost roughly 10× less than fresh tokens.`,
    action: 'Going from 0% to 60% cache hit rate cuts trace cost by 80–90% with no change to model behavior. Keep instruction files and early-turn context stable between calls so the cache stays warm.',
    affectedSessions: withCalls.length,
    sessionIds: withCalls.map(s => s.sessionId),
    priority: avg < 0.3 ? 'high' : 'medium',
  }
}

function loopSignalActions(sessions: SessionSummaryCard[], plan: PlanUsageSnapshot | null): CostSavingAction[] {
  const byType = new Map<LoopSignalType, { count: number; sessionIds: Set<string>; patternName: string; action: string; severity: 'warning' | 'critical'; usd: number; pts: number }>()
  for (const s of sessions) {
    const seenTypes = new Set<LoopSignalType>()
    const provider = providerOfSource(s.source)
    const onPlan = !!provider && !!plan?.sessions[s.sessionId]
    for (const signal of s.loopSignals ?? []) {
      if (seenTypes.has(signal.type)) continue
      seenTypes.add(signal.type)
      const entry = byType.get(signal.type) ?? { count: 0, sessionIds: new Set<string>(), patternName: signal.patternName, action: signal.action, severity: 'warning' as const, usd: 0, pts: 0 }
      if (signal.severity === 'critical') entry.severity = 'critical'
      entry.count++
      entry.sessionIds.add(s.sessionId)
      if (signal.wasteUsd && signal.wasteUsd > 0) {
        entry.usd += signal.wasteUsd
        const pts = onPlan && provider ? weeklyPointsFor(plan, provider, signal.wasteUsd) : undefined
        if (pts !== undefined) entry.pts += pts
      }
      byType.set(signal.type, entry)
    }
  }

  const results: CostSavingAction[] = []
  for (const [type, { count, sessionIds, patternName, action, severity, usd, pts }] of byType) {
    const pct = sessionIds.size / sessions.length
    results.push({
      id: `loop_signal:${type}`,
      kind: 'loop_signal',
      title: patternName,
      evidence: `Detected in ${count} of ${sessions.length} trace${sessions.length === 1 ? '' : 's'} (${Math.round(pct * 100)}%). Based on a heuristic, so it may include false positives.`,
      action,
      affectedSessions: sessionIds.size,
      sessionIds: [...sessionIds],
      priority: pct >= 0.2 ? 'high' : pct >= 0.08 ? 'medium' : 'low',
      loopSignalType: type,
      loopSignalSeverity: severity,
      ...(usd > 0 ? { estimatedUsd: usd } : {}),
      ...(pts > 0 ? { limitPts: pts } : {}),
    })
  }
  return results.sort((a, b) => b.affectedSessions - a.affectedSessions)
}

/** Lightweight count-only version of instructionAdvisor.ts's getHotFileSuggestions (same 40%
 *  threshold) — the full suggestion text/apply flow already lives in the Instructions tab; this
 *  just needs to know whether that tab has something worth pointing at. */
function hotFileAction(sessions: SessionSummaryCard[], existingInstructionText: string): CostSavingAction | null {
  if (sessions.length < 5) return null
  const existingLower = existingInstructionText.toLowerCase()
  // Whether each distinct path is eligible, decided once — the same few files recur across
  // thousands of sessions, and re-scanning the instruction text for each occurrence dominated.
  const eligible = new Map<string, boolean>()
  const fileSessionIds = new Map<string, Set<string>>()
  for (const s of sessions) {
    for (const f of [...(s.filesRead ?? []), ...(s.filesChanged ?? [])]) {
      let ok = eligible.get(f)
      if (ok === undefined) {
        const basename = f.replace(/\\/g, '/').split('/').pop() ?? f
        ok = !(basename.length < 4 || basename === 'index.ts' || basename === 'index.js')
          && !existingLower.includes(basename.toLowerCase())
        eligible.set(f, ok)
      }
      if (!ok) continue
      if (!fileSessionIds.has(f)) fileSessionIds.set(f, new Set())
      fileSessionIds.get(f)!.add(s.sessionId)
    }
  }
  const qualifying = [...fileSessionIds.entries()].filter(([, ids]) => ids.size / sessions.length >= HOT_FILE_THRESHOLD)
  if (qualifying.length === 0) return null
  const maxPct = Math.max(...qualifying.map(([, ids]) => ids.size / sessions.length))
  // Every trace that touched one of the undocumented hot files.
  const touched = new Set<string>()
  for (const [, ids] of qualifying) for (const id of ids) touched.add(id)
  return {
    id: 'hot_file_pointer',
    kind: 'hot_file',
    title: `${qualifying.length} file${qualifying.length === 1 ? '' : 's'} read often but missing from your instruction file`,
    evidence: `Each undocumented file the agent has to discover costs ~2–3 extra turns per trace.`,
    action: 'See the Instructions tab for ready-to-paste suggestions, one per file.',
    affectedSessions: Math.round(maxPct * sessions.length),
    sessionIds: [...touched],
    priority: maxPct >= 0.6 ? 'high' : 'medium',
  }
}

const formatCompact = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)

/** The developer's own skills that were listed in many recent traces and never loaded
 *  (skills.ts): their descriptions rode along on every request for nothing. */
function unusedSkillsAction(sessions: SessionSummaryCard[], nowMs?: number): CostSavingAction | null {
  const u = unusedSkills(sessions, nowMs)
  if (!u) return null
  const n = u.skills.length
  const names = u.skills.slice(0, 5).map(r => r.name).join(', ') + (n > 5 ? `, and ${n - 5} more` : '')
  const pct = u.share * 100
  return {
    id: 'unused_skills',
    kind: 'unused_skills',
    title: `${n} skill${n === 1 ? '' : 's'} never loaded in ${UNUSED_SKILL_WINDOW_DAYS} days`,
    evidence: `${names}. ${n === 1 ? 'Its description was' : 'Their descriptions were'} sent with every request: about ${formatCompact(u.tokens)} tokens across ${u.sessionIds.length} trace${u.sessionIds.length === 1 ? '' : 's'} (${pct < 0.1 ? '<0.1' : pct.toFixed(1)}% of their input). Claude Code only; token counts are estimates.`,
    action: `Delete the skill${n === 1 ? '' : 's'} you no longer need from .claude/skills/ (the repo's) or ~/.claude/skills/ (your own), or shorten ${n === 1 ? 'its' : 'their'} description${n === 1 ? '' : 's'}: the body only costs when a skill loads, the description costs every time.`,
    affectedSessions: u.sessionIds.length,
    sessionIds: u.sessionIds,
    priority: u.share >= UNUSED_SKILL_HIGH_SHARE ? 'high' : u.share >= UNUSED_SKILL_MEDIUM_SHARE ? 'medium' : 'low',
  }
}

/** MCP servers set up for a repo and never called across its recent Claude Code traces
 *  (mcpUsage.ts): their tool definitions rode along on every request. The token cost isn't in the
 *  transcript, so this one carries no estimate and ranks medium. */
function unusedMcpAction(sessions: SessionSummaryCard[], servers: Record<string, McpServerRef[] | undefined>, nowMs?: number): CostSavingAction | null {
  const unused = unusedMcpServers(mcpServerUsage(sessions, servers, nowMs))
  if (unused.length === 0) return null
  const n = unused.length
  const names = unused.slice(0, 5).map(r => r.name).join(', ') + (n > 5 ? `, and ${n - 5} more` : '')
  const ids = [...new Set(unused.flatMap(r => r.traceIds))]
  const scopes = new Set(unused.map(r => r.scope))
  const where = [
    scopes.has('project') ? 'the repo\'s .mcp.json' : null,
    scopes.has('local') || scopes.has('user') ? '`claude mcp remove <name>` (yours)' : null,
  ].filter(Boolean).join(' or ')
  return {
    id: 'unused_mcp',
    kind: 'unused_mcp',
    title: `${n} MCP server${n === 1 ? '' : 's'} never called in ${UNUSED_MCP_WINDOW_DAYS} days`,
    evidence: `${names}. ${n === 1 ? 'It is' : 'They are'} set up for Claude Code here, and ${n === 1 ? 'its' : 'their'} tool definitions were sent with every request across ${ids.length} trace${ids.length === 1 ? '' : 's'} without one call.`,
    action: `Remove the server${n === 1 ? '' : 's'} you no longer use, in ${where}, or turn ${n === 1 ? 'it' : 'them'} off for this repo; add ${n === 1 ? 'it' : 'them'} back when a task needs ${n === 1 ? 'it' : 'them'}.`,
    affectedSessions: ids.length,
    sessionIds: ids,
    priority: 'medium',
  }
}

const PRIORITY_WEIGHT: Record<CostSavingAction['priority'], number> = { high: 2, medium: 1, low: 0 }

/**
 * The ranked "how to save money" list: cache hit rate (the single biggest lever by magnitude,
 * when it's actually low) first, then loop-signal actions and the hot-file pointer interleaved by
 * priority and how many sessions each affects.
 */
export function getCostSavingActions(
  sessions: SessionSummaryCard[],
  existingInstructionText: string,
  plan: PlanUsageSnapshot | null = null,
  nowMs?: number,
  mcpServers: Record<string, McpServerRef[] | undefined> = {},
): CostSavingAction[] {
  if (sessions.length === 0) return []

  const cacheAction = aggregateCacheHitRate(sessions)
  const hotFile = hotFileAction(sessions, existingInstructionText)
  const skills = unusedSkillsAction(sessions, nowMs)
  const mcp = unusedMcpAction(sessions, mcpServers, nowMs)
  const rest = [...loopSignalActions(sessions, plan), ...(hotFile ? [hotFile] : []), ...(skills ? [skills] : []), ...(mcp ? [mcp] : [])]
    .sort((a, b) => {
      const weightDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
      if (weightDiff !== 0) return weightDiff
      return b.affectedSessions - a.affectedSessions
    })

  const ordered = cacheAction ? [cacheAction, ...rest] : rest
  // Subscription users pay in plan-limit points, not dollars: when any action can be measured in
  // them, those lead, largest first; the rest keep their order after them.
  const priced = ordered.filter(a => a.limitPts !== undefined).sort((a, b) => b.limitPts! - a.limitPts!)
  return priced.length > 0 ? [...priced, ...ordered.filter(a => a.limitPts === undefined)] : ordered
}
