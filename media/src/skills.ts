/**
 * Skills across the traces in view (core plan 09, part 2): which skills the agent was given,
 * which it loaded, what each costs, and which were never used. Pure aggregation over the
 * `skills` that Claude Code cards carry (src/claudeSkills.ts); cards without it (other agents, an
 * older Claude Code) are "not reported" and left out of every count, never read as "no skills".
 *
 * Every listed skill's description is sent with every request; a skill's body only when it
 * loads. So an unused skill costs its description × the requests it rode along on. Token counts
 * are estimates (characters / 4).
 */
import type { SessionSummaryCard, SkillScope } from './types'

/** Lookback for "never loaded": a skill unused over this window is a candidate to remove. */
export const UNUSED_SKILL_WINDOW_DAYS = 30
/** A skill must have been listed in at least this many traces in the window before "never
 *  loaded" means anything (a new skill, or a quiet month, isn't evidence). */
export const UNUSED_SKILL_MIN_TRACES = 20
/** Share of the input tokens of the traces it rode along on, at or above which the unused-skills
 *  action ranks high / medium. Below the medium floor it ranks low. */
export const UNUSED_SKILL_HIGH_SHARE = 0.03
export const UNUSED_SKILL_MEDIUM_SHARE = 0.01

/** Scopes a developer can act on: the repo's own skills and their own. Plugin and built-in
 *  skills are listed, never suggested for removal. */
export function isOwnSkill(scope: SkillScope): boolean {
  return scope === 'project' || scope === 'user'
}

export interface SkillRow {
  name: string
  scope: SkillScope
  /** Estimated tokens of its description, as last listed. */
  descriptionTokens: number
  /** Traces it was listed in, and the requests (LLM calls) of those traces. */
  tracesListed: number
  requestsListed: number
  /** Traces that loaded it at least once, and its loads in all. */
  tracesLoaded: number
  loads: number
  /** Mean estimated tokens a load added, over loads whose body size is known; null when none is. */
  tokensPerLoad: number | null
  /** The traces it was listed in (what "Show traces" opens). */
  sessionIds: string[]
}

export interface SkillUsage {
  /** Traces in view that report skills (Claude Code with a listing). */
  reportingTraces: number
  /** Median estimated description tokens per request over those traces. */
  medianDescriptionTokens: number
  /** Description tokens × requests, over input tokens, across the reporting traces. */
  descriptionShare: number
  rows: SkillRow[]
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

export function skillUsage(sessions: SessionSummaryCard[]): SkillUsage {
  const byName = new Map<string, SkillRow & { loadTokenSum: number; loadTokenN: number; lastSeen: string }>()
  const reporting = sessions.filter(s => s.skills)
  let descTokens = 0, inputTokens = 0
  for (const s of reporting) {
    const sk = s.skills!
    const calls = Math.max(1, s.totalLlmCalls)
    descTokens += sk.descriptionTokens * calls
    inputTokens += s.inputTokens
    for (const a of sk.available) {
      const row = byName.get(a.name) ?? { name: a.name, scope: a.scope, descriptionTokens: a.descriptionTokens, tracesListed: 0, requestsListed: 0, tracesLoaded: 0, loads: 0, tokensPerLoad: null, sessionIds: [], loadTokenSum: 0, loadTokenN: 0, lastSeen: '' }
      row.tracesListed++
      row.requestsListed += calls
      row.sessionIds.push(s.sessionId)
      // The newest listing's description and scope win (a skill edited mid-window).
      if (s.startTime >= row.lastSeen) { row.lastSeen = s.startTime; row.descriptionTokens = a.descriptionTokens; row.scope = a.scope }
      byName.set(a.name, row)
    }
    const loadedHere = new Set<string>()
    for (const l of sk.loads) {
      const row = byName.get(l.name) ?? { name: l.name, scope: l.scope, descriptionTokens: 0, tracesListed: 0, requestsListed: 0, tracesLoaded: 0, loads: 0, tokensPerLoad: null, sessionIds: [], loadTokenSum: 0, loadTokenN: 0, lastSeen: '' }
      row.loads++
      if (l.tokens !== null) { row.loadTokenSum += l.tokens; row.loadTokenN++ }
      if (!loadedHere.has(l.name)) { loadedHere.add(l.name); row.tracesLoaded++ }
      byName.set(l.name, row)
    }
  }
  const rows: SkillRow[] = [...byName.values()].map(({ loadTokenSum, loadTokenN, lastSeen: _lastSeen, ...r }) => ({
    ...r, tokensPerLoad: loadTokenN > 0 ? Math.round(loadTokenSum / loadTokenN) : null,
  }))
  rows.sort((a, b) => (b.loads - a.loads) || (b.descriptionTokens * b.requestsListed - a.descriptionTokens * a.requestsListed) || a.name.localeCompare(b.name))
  return {
    reportingTraces: reporting.length,
    medianDescriptionTokens: median(reporting.map(s => s.skills!.descriptionTokens)),
    descriptionShare: inputTokens > 0 ? descTokens / inputTokens : 0,
    rows,
  }
}

export interface UnusedSkills {
  skills: SkillRow[]
  /** Description tokens × requests, summed over the unused skills: what keeping them cost. */
  tokens: number
  /** That over the input tokens of the traces they were listed in. */
  share: number
  sessionIds: string[]
}

/**
 * The developer's own skills (project or user scope) listed in at least UNUSED_SKILL_MIN_TRACES
 * traces over the last UNUSED_SKILL_WINDOW_DAYS days and loaded in none of them. Null when there
 * are none, or no trace in the window reports skills.
 */
export function unusedSkills(sessions: SessionSummaryCard[], nowMs = Date.now()): UnusedSkills | null {
  const since = nowMs - UNUSED_SKILL_WINDOW_DAYS * 86_400_000
  const recent = sessions.filter(s => s.skills && (Date.parse(s.startTime) || 0) >= since)
  if (recent.length === 0) return null
  const rows = skillUsage(recent).rows.filter(r => isOwnSkill(r.scope) && r.loads === 0 && r.tracesListed >= UNUSED_SKILL_MIN_TRACES)
  if (rows.length === 0) return null
  const ids = new Set(rows.flatMap(r => r.sessionIds))
  const input = recent.filter(s => ids.has(s.sessionId)).reduce((n, s) => n + s.inputTokens, 0)
  const tokens = rows.reduce((n, r) => n + r.descriptionTokens * r.requestsListed, 0)
  return { skills: rows, tokens, share: input > 0 ? tokens / input : 0, sessionIds: [...ids] }
}
