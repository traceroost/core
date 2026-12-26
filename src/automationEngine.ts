/**
 * Server-side port of the Automation feature's threshold evaluation, so MCP tools can check for
 * triggered corrections without going through the webview.
 *
 * This is a parallel implementation, not a shared import — media/src/tabs/Automation.tsx has its
 * own copy of this same logic (webview code can't import from src/, see media/tsconfig.json's
 * rootDir). Keep the two in sync by hand if the detection rules or defaults change.
 *
 * Known simplification vs. the webview version: there is no server-side equivalent of the
 * per-user threshold customization stored in the browser's localStorage (traceRoost.automationConfigs,
 * traceRoost.agentProfiles) — this always evaluates against the same defaults shown in the
 * Settings panel until a user changes them there. Fired-trigger dedup is in-memory only and
 * resets on server restart.
 */

import * as path from 'path'
import type { SessionSummaryCard, TimelineEntry } from './summarizers/summarizerTypes'
import { normalizeToolInput, toolCallKey } from './toolCallIdentity'

// ── Agent profiles (mirrors media/src/agentProfiles.ts defaults) ───────────────

export type AgentSource = SessionSummaryCard['source']

interface AgentThresholdProfile {
  contextWindowTokens: number
  turnNudge: number
  identicalRepeatNudge: number
  consecutiveErrorNudge: number
}

type AgentThresholdProfiles = Record<AgentSource, AgentThresholdProfile>

const DEFAULT_AGENT_PROFILES: AgentThresholdProfiles = {
  claude_code: { contextWindowTokens: 200000, turnNudge: 80,  identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  copilot:     { contextWindowTokens: 128000, turnNudge: 150, identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  codex:       { contextWindowTokens: 400000, turnNudge: 250, identicalRepeatNudge: 4, consecutiveErrorNudge: 4 },
  opencode:    { contextWindowTokens: 200000, turnNudge: 80,  identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  // Placeholder, not yet calibrated against real Cursor CLI session data (see runbooks/
  // SIGNAL_CALIBRATION.md) — copied from claude_code/opencode's defaults as a starting point.
  cursor:      { contextWindowTokens: 200000, turnNudge: 80,  identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  // Placeholder, not calibrated (no real agy session data yet). The window is the 1M tokens every
  // Gemini model agy serves has in src/pricing.ts; the turn/repeat/error nudges copy claude_code's.
  antigravity: { contextWindowTokens: 1000000, turnNudge: 80, identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  // Placeholders, not calibrated (no real session data yet), like antigravity's. Gemini CLI serves
  // the 1M-token Gemini models; Cline's window depends on the model it is pointed at, so it takes
  // claude_code's (Cline is most often run with Claude).
  gemini:      { contextWindowTokens: 1000000, turnNudge: 80, identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
  cline:       { contextWindowTokens: 200000, turnNudge: 80,  identicalRepeatNudge: 3, consecutiveErrorNudge: 3 },
}

function resolveAgentProfile(source: AgentSource | null | undefined): AgentThresholdProfile {
  if (source && DEFAULT_AGENT_PROFILES[source]) return DEFAULT_AGENT_PROFILES[source]
  return DEFAULT_AGENT_PROFILES.copilot
}

// ── Automation configs (mirrors media/src/tabs/Automation.tsx DEFAULT_AUTOMATION_CONFIGS) ──────

export type AutomationId = 'context_compaction' | 'loop_break' | 'error_cascade' | 'high_turns'

interface AutomationConfig {
  id: AutomationId
  label: string
  threshold: number // context_compaction fallback — the other three use per-agent profile thresholds
  /** Per-agent thresholds (context_compaction only) — 70% of each agent's context window, matching
   *  media/src/tabs/Automation.tsx's agentThresholds. A flat 140K would never fire for Copilot's
   *  128K window. */
  agentThresholds?: Partial<Record<AgentSource, number>>
}

const DEFAULT_AUTOMATION_CONFIGS: AutomationConfig[] = [
  { id: 'context_compaction', label: 'Context Compaction', threshold: 140000,
    agentThresholds: { claude_code: 140000, copilot: 89600, codex: 280000, opencode: 140000, cursor: 140000, antigravity: 700000 } },
  { id: 'loop_break',         label: 'Loop Breaker',        threshold: 3 },
  { id: 'error_cascade',      label: 'Error Cascade Stop',  threshold: 3 },
  { id: 'high_turns',         label: 'Turn Limit Wrap-up',  threshold: 120 },
]

const HARD_STOP_IDENTICAL_TOOL_REPEATS = 8
const HARD_STOP_CONSECUTIVE_ERRORS = 8
const AUTOMATION_RECENCY_MS = 120_000 // only evaluate sessions with activity in the last 2 minutes

// ── Session-metric helpers (ported from media/src/sessionMetrics.ts) ───────────

function toolName(entry: TimelineEntry): string {
  return (entry.label ?? '').trim().split(/\s+/)[0] || 'tool'
}

function changesFiles(entry: TimelineEntry): boolean {
  if ((entry.editDetails ?? []).length > 0) return true
  const label = (entry.label ?? '').toLowerCase()
  return label.includes('write') || label.includes('edit') || label.includes('create_file')
}

function getIdenticalToolRepeat(timeline: TimelineEntry[]): { display: string; count: number } | null {
  const counts = new Map<string, { display: string; count: number; fileChangeGeneration: number }>()
  let best: { display: string; count: number } | null = null
  let fileChangeGeneration = 0
  for (const entry of timeline) {
    const key = entry.type === 'tool' ? toolCallKey(entry) : null
    // A tool entry with no identity (bare tool name, no arguments, no result — toolCallIdentity.ts)
    // can't be said to repeat anything, so it neither extends nor starts a count.
    if (key) {
      const tool = toolName(entry)
      const normalizedInput = normalizeToolInput(entry.toolInput)
      const current = counts.get(key)
      const count = current && current.fileChangeGeneration === fileChangeGeneration ? current.count + 1 : 1
      const display = normalizedInput ? tool + ' ' + normalizedInput.slice(0, 90) : (entry.label ?? tool)
      counts.set(key, { display, count, fileChangeGeneration })
      if (count > 1 && (!best || count > best.count)) best = { display, count }
    }
    if (changesFiles(entry)) fileChangeGeneration++
  }
  return best
}

function getErrorHealth(timeline: TimelineEntry[], fallbackErrorCount: number): { maxConsecutive: number; errorCount: number; recentErrors: string[] } {
  const measured = timeline.filter(e => e.type === 'llm' || e.type === 'tool')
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
  return { maxConsecutive, errorCount: Math.max(errorCount, fallbackErrorCount), recentErrors: recentErrors.slice(-3) }
}

function getPeakContextTokens(session: SessionSummaryCard, timeline: TimelineEntry[]): number {
  const llmInputs = timeline.filter(e => e.type === 'llm').map(e => e.inputTokens ?? 0).filter(n => n > 0)
  if (llmInputs.length > 0) return Math.max(...llmInputs)
  return session.totalLlmCalls > 0 ? Math.round((session.inputTokens ?? 0) / session.totalLlmCalls) : 0
}

// ── Evaluation ───────────────────────────────────────────────────────────────

interface AutomationEvaluation {
  triggered: boolean
  stage: 'nudge' | 'hard_stop'
  threshold: number
  unit: string
  evidence: string
}

function evaluateAutomation(cfg: AutomationConfig, session: SessionSummaryCard, timeline: TimelineEntry[]): AutomationEvaluation {
  const profile = resolveAgentProfile(session.source)
  switch (cfg.id) {
    case 'context_compaction': {
      const peakTokens = getPeakContextTokens(session, timeline)
      const threshold = cfg.agentThresholds?.[session.source] ?? cfg.threshold
      return {
        triggered: peakTokens >= threshold,
        stage: 'nudge',
        threshold,
        unit: 'tokens',
        evidence: `peak context ${peakTokens.toLocaleString()} tokens`,
      }
    }
    case 'loop_break': {
      const repeat = getIdenticalToolRepeat(timeline)
      const count = repeat?.count ?? 0
      const stage = count >= HARD_STOP_IDENTICAL_TOOL_REPEATS ? 'hard_stop' : 'nudge'
      return {
        triggered: count >= profile.identicalRepeatNudge,
        stage,
        threshold: stage === 'hard_stop' ? HARD_STOP_IDENTICAL_TOOL_REPEATS : profile.identicalRepeatNudge,
        unit: 'identical repeats',
        evidence: repeat
          ? `"${repeat.display}" repeated ${count} times without intervening file changes`
          : 'no identical tool repeat detected',
      }
    }
    case 'error_cascade': {
      const health = getErrorHealth(timeline, session.errors ?? 0)
      const stage = health.maxConsecutive >= HARD_STOP_CONSECUTIVE_ERRORS ? 'hard_stop' : 'nudge'
      return {
        triggered: health.maxConsecutive >= profile.consecutiveErrorNudge,
        stage,
        threshold: stage === 'hard_stop' ? HARD_STOP_CONSECUTIVE_ERRORS : profile.consecutiveErrorNudge,
        unit: 'consecutive errors',
        evidence: `${health.maxConsecutive} consecutive error(s), ${health.errorCount} total error(s)`,
      }
    }
    case 'high_turns': {
      const turns = session.totalLlmCalls ?? 0
      return {
        triggered: turns >= profile.turnNudge,
        stage: 'nudge',
        threshold: profile.turnNudge,
        unit: 'LLM turns',
        evidence: `${turns} LLM turn(s)`,
      }
    }
  }
}

function buildPrompt(cfg: AutomationConfig, session: SessionSummaryCard, timeline: TimelineEntry[], evaluation: AutomationEvaluation): string {
  const evidenceBlock = `Triggering evidence:
- Trace: ${(session.userRequest ?? '').slice(0, 70) || '(trace in progress)'}
- Signal: ${evaluation.evidence}
- Threshold: ${evaluation.threshold.toLocaleString()} ${evaluation.unit}
`
  const hardStop = evaluation.stage === 'hard_stop'
  switch (cfg.id) {
    case 'context_compaction': {
      const peakTokens = getPeakContextTokens(session, timeline)
      return `${evidenceBlock}
Your conversation context is large: peak input is ${peakTokens.toLocaleString()} tokens, crossing the ${evaluation.threshold.toLocaleString()}-token threshold configured for this agent.

Please do the following right now:
1. Write a compact summary of: key decisions made, files changed, and what still needs to be done
2. Continue the task using only this summary as working context, discarding the detailed history

This will reduce token cost and prevent context window exhaustion.`
    }
    case 'loop_break': {
      const repeat = getIdenticalToolRepeat(timeline)
      const repeatedAction = repeat?.display ?? 'the same tool call'
      const count = repeat?.count ?? 0
      return `${hardStop ? 'HARD STOP.\n\n' : ''}${evidenceBlock}
You have repeated the identical tool call "${repeatedAction}" ${count} times in this session. This indicates a stuck loop.

Stop calling that tool with those arguments immediately and:
1. Explain what you were trying to accomplish with this tool
2. Describe why the repeated calls have not worked
3. Choose a completely different approach to reach the goal

${hardStop ? 'Do not make another tool call until you have written the diagnosis and a different plan.' : 'If you are genuinely blocked, ask for clarification rather than retrying the same action.'}`
    }
    case 'error_cascade': {
      const health = getErrorHealth(timeline, session.errors ?? 0)
      const recentErrors = health.recentErrors.map(e => `  - ${e}`).join('\n')
      return `${hardStop ? 'HARD STOP.\n\n' : ''}${evidenceBlock}
This session has hit ${health.maxConsecutive} consecutive error(s)${recentErrors ? `:\n${recentErrors}\n` : '. '}
Stop attempting the current approach and:
1. Identify the root cause of these repeated failures
2. Propose a different strategy before making any more tool calls
3. If you are blocked by missing information or permissions, say so explicitly

${hardStop ? 'Do not make another tool call until the root cause and new strategy are clear.' : 'Do not proceed until you have a clear reason to believe the next attempt will succeed.'}`
    }
    case 'high_turns': {
      const turns = session.totalLlmCalls ?? 0
      return `${evidenceBlock}
This session has made ${turns} LLM calls. Please assess where things stand:

1. Summarize what has been completed
2. List what remains to be done
3. Decide whether you can finish in a few more steps
4. If not, stop and explain what guidance or information is needed

Aim to reach a clear stopping point or completion within the next 2-3 steps.`
    }
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

export interface AutomationTrigger {
  automationId: AutomationId
  label: string
  sessionId: string
  sessionTitle: string
  agent: string
  prompt: string
  evidence: string
}

// In-memory dedup so repeated polling of an unresolved trigger doesn't keep re-surfacing the
// identical prompt. Process-lifetime only — resets on server restart, not persisted to disk.
const firedSet = new Set<string>()

/** Windows-style path: a drive letter (`C:\`, `c:/`) or a UNC share (`\\host\share`). */
const WINDOWS_PATH_RE = /^(?:[a-zA-Z]:[\\/]|\\\\)/

/** Comparable form of a workspace path: resolved (`.`/`..` collapsed), `/` separators, no
 *  trailing separator, and lower-cased when Windows-style (those filesystems are case-insensitive). */
function normalizeWorkspacePath(p: string): string {
  const win = WINDOWS_PATH_RE.test(p)
  const resolved = (win ? path.win32.resolve(p) : path.posix.resolve(p.replace(/\\/g, '/'))).replace(/\\/g, '/')
  const trimmed = resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
  return win ? trimmed.toLowerCase() : trimmed
}

/** True when `sessionWs` is `workspace` or inside it — on a path-segment boundary, so `/repo`
 *  doesn't match `/repo-other`. Both sides are normalized first (see normalizeWorkspacePath), so
 *  `C:\Work\Repo\` matches a session recorded at `c:/work/repo/pkg`. An empty `workspace`
 *  matches nothing (it used to match every session, since every string starts with ''). */
export function workspaceMatches(sessionWs: string, workspace: string): boolean {
  if (!workspace.trim() || !sessionWs.trim()) return false
  const a = normalizeWorkspacePath(sessionWs)
  const b = normalizeWorkspacePath(workspace)
  return a === b || a.startsWith(b.endsWith('/') ? b : b + '/')
}

/**
 * Evaluates the four built-in automations against a workspace's currently in-progress,
 * recently-active session(s), using default thresholds (see module doc comment for why these
 * can't reflect a user's in-app customization). Read-only — no notification, no file write.
 */
export function checkAutomationTriggers(
  sessions: SessionSummaryCard[],
  workspace: string,
  getTimeline: (sessionId: string) => TimelineEntry[],
): AutomationTrigger[] {
  const inProgress = sessions.filter(s => s.outcome === 'unknown' && workspaceMatches(s.workspace ?? '', workspace))
  if (!inProgress.length) return []

  const now = Date.now()
  const triggers: AutomationTrigger[] = []

  for (const session of inProgress) {
    const timeline = getTimeline(session.sessionId)
    const lastEntry = timeline.length > 0 ? timeline[timeline.length - 1] : null
    const lastTs = lastEntry?.timestamp ?? session.startTime
    if (!lastTs) continue
    const tsNum = Date.parse(lastTs)
    if (!Number.isFinite(tsNum) || now - tsNum >= AUTOMATION_RECENCY_MS) continue

    for (const cfg of DEFAULT_AUTOMATION_CONFIGS) {
      const evaluation = evaluateAutomation(cfg, session, timeline)
      if (!evaluation.triggered) continue

      const key = `${cfg.id}:${session.sessionId}:${evaluation.stage}:${evaluation.threshold}`
      if (firedSet.has(key)) continue
      firedSet.add(key)

      const prompt = buildPrompt(cfg, session, timeline, evaluation)
      triggers.push({
        automationId: cfg.id,
        label: evaluation.stage === 'hard_stop' ? cfg.label + ' Hard Stop' : cfg.label,
        sessionId: session.sessionId,
        sessionTitle: (session.userRequest ?? '').slice(0, 70) || '(trace in progress)',
        agent: session.source ?? 'generic',
        prompt,
        evidence: evaluation.evidence,
      })
    }
  }

  return triggers
}
