// Browser-side type definitions for TraceRoost dashboard
// These mirror the backend types from src/types.ts and src/summarizers/summarizerTypes.ts

import type { CaptureGap } from './captureGaps'
import type { SessionLanguage, SecondaryLanguage } from './language'

export interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startTime: string
  endTime: string
  attributes: SpanAttribute[]
  status?: SpanStatus
  receivedAt?: number
}

export interface SpanAttribute {
  key: string
  value: {
    stringValue?: string
    intValue?: number
    doubleValue?: number
    boolValue?: boolean
    arrayValue?: unknown
    kvlistValue?: unknown
  }
}

export interface SpanStatus {
  code: number
  message?: string
}

export type LoopSignalType =
  | 'exact_tool_repeat'
  | 'edit_revert_cycle'
  | 'error_recurrence'
  | 'runaway_steps'
  | 'token_runaway'
  | 'chronic_tool_failures'
  | 'context_flooding_risk'
  | 'hallucinated_import'
  | 'failed_check_submission'
  | 'tool_call_cycle'
  | 'file_reread'
  | 'cache_miss'
  | 'ttl_expiry'
  | 'low_cache_hit_ratio'
  | 'budget_overrun'
  | 'model_tier_mismatch'

/** Signal types listed in the catalog (Help, SIGNAL_FORMULAS). Mirrors CatalogSignalType in
 *  ../../src/loopDetector.ts: types folded into another signal stay in LoopSignalType for stored
 *  traces only. */
export type CatalogSignalType = Exclude<LoopSignalType, 'ttl_expiry' | 'low_cache_hit_ratio' | 'tool_call_cycle'>

export interface LoopSignal {
  type: LoopSignalType
  severity: 'warning' | 'critical'
  evidence: string
  count: number
  examples: string[]
  patternName: string
  action: string
  /** Estimated avoidable cost in USD, for the signals that can price it (file_reread,
   *  cache_miss). The Advisor converts it to plan-limit points for subscription users. */
  wasteUsd?: number
  /** Mirrors src/types.ts — the measured value against the threshold it crossed. Absent on
   *  signals stored before evidence tracking existed. */
  trigger?: string
  /** Mirrors src/types.ts — the timeline entries behind the signal (see src/signalEvidence.ts). */
  steps?: SignalStep[]
  stepsTotal?: number
  range?: { from: number; to: number; note: string }
}

/** Mirrors src/types.ts's SignalStep. `index` is a position in the session's full timeline
 *  (background entries included), `spanId` confirms it — see resolveStepIndex in signalEvidence.tsx. */
export interface SignalStep {
  index: number
  spanId: string
  label: string
  note: string
  role: 'trigger' | 'context'
  /** The thing itself, excerpted — the edit's old → new text, the error line, the import line. */
  detail?: string
}

// Mirrors src/gitOutcome.ts. Fetched lazily per session (see sessionTimelines in state.ts for the
// same lazy-cache pattern) — never eagerly computed for every loaded session.
export type FileOutcome = 'merged' | 'committed' | 'abandoned' | 'ambiguous'

export interface GitOutcome {
  overall: FileOutcome
  files: Record<string, FileOutcome>
  reason: string
}

// Mirrors src/actionLog.ts's ActionLogEntry — see action-log.md. Pushed via an `actionLog` message.
export interface ActionLogEntry {
  id: number
  cwd: string
  gloss: string | null
  raw: string
  startedAt: number
  finishedAt: number | null
  failed: boolean
}

export interface SessionSummaryCard {
  sessionId: string
  traceId: string
  source: 'copilot' | 'claude_code' | 'codex' | 'opencode' | 'cursor' | 'antigravity' | 'gemini' | 'cline'
  dataSource: 'otel' | 'log'
  initiator?: 'user' | 'agent' | 'api'
  conversationId?: string
  workspace: string
  projectPath?: string
  userRequest: string
  model: string
  /** Distinct models used across this session's LLM calls, ordered by token volume (descending). `model` is `models[0]`. */
  models?: string[]
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  /** Of cacheCreateTokens, the writes with a 1-hour TTL (Claude Code's transcripts say which); the
   *  rest are 5-minute writes. Priced at 2x input instead of 1.25x (pricing.ts). */
  cacheCreate1hTokens?: number
  cacheHitRate: number
  durationMs: number
  startTime: string
  filesRead: string[]
  filesSearched: string[]
  filesChanged: string[]
  filesChangedNote?: string
  toolCounts: Record<string, number>
  totalToolCalls: number
  totalLlmCalls: number
  errors: number
  outcome: 'text_response' | 'tool_calls' | 'unknown'
  timeline: TimelineEntry[]
  backgroundSpans: BackgroundSpanSummary[]
  loopSignals: LoopSignal[]
  peakContextPerTurn?: number
  filesWritten: string[]
  /** Mirrors src/oneShotRate.ts's OneShotStats. Absent on cards computed before this field existed. */
  oneShotStats?: OneShotStats
  /** Mirrors src/summarizers/summarizerTypes.ts — see media/src/language.ts. Absent on rows stored
   *  before language tracking existed (shown "—"). */
  language?: SessionLanguage
  languageSecondary?: SecondaryLanguage | null
  /** Mirrors src/summarizers/summarizerTypes.ts — see src/editStats.ts. Agent-authored edits, not
   *  git stats; lines are undefined when the source records no edit contents. */
  filesChangedCount?: number
  linesAdded?: number
  linesRemoved?: number
  /** Mirrors src/claudeSkills.ts's TraceSkills (Claude Code only). Absent = not reported, never
   *  "no skills". */
  skills?: TraceSkills
  /** Mirrors src/captureGaps.ts: where this trace's own record is damaged or cut short. Absent =
   *  whole (or stored before this existed). See media/src/captureGaps.ts. */
  captureGaps?: CaptureGap[]
}

/** Mirrors src/claudeSkills.ts. */
export type SkillScope = 'project' | 'user' | 'plugin' | 'builtin'
export interface TraceSkills {
  available: Array<{ name: string; descriptionTokens: number; scope: SkillScope }>
  descriptionTokens: number
  loads: Array<{ name: string; timestamp: string; tokens: number | null; scope: SkillScope }>
}

export interface OneShotStats {
  filesConsidered: number
  oneShotFiles: number
  retriedFiles: number
  totalEdits: number
}

export interface TimelineEntry {
  type: 'llm' | 'tool' | 'user_input' | 'background'
  spanId: string
  label: string
  thinking?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreateTokens?: number
  /** Of cacheCreateTokens, the writes with a 1-hour TTL. */
  cacheCreate1hTokens?: number
  ttft?: number
  durationMs: number
  action?: string
  responseText?: string
  resultSummary?: string
  fullResult?: string
  toolInput?: string
  decision?: string
  isError: boolean
  errorMessage?: string
  timestamp: string
  editDetails?: EditDetail[]
}

export interface EditDetail {
  filePath: string
  oldString?: string
  newString?: string
  content?: string
  toolName?: string
}

export interface EfficiencyReport {
  totalInputTokens: number
  totalOutputTokens: number
  totalLlmCalls: number
  avgInputPerCall: number
  avgTtft: number
  cacheHitRate: number
  toolDefWaste: number
  sysInstructionWaste: number
  topTokenConsumers: Array<{ label: string; tokens: number }>
}

export interface BackgroundSpanSummary {
  name: string
  model: string
  purpose: string
  inputTokens: number
  outputTokens: number
}

export interface FullSummary {
  sessions: SessionSummaryCard[]
  backgroundSpans: BackgroundSpanSummary[]
  efficiency: EfficiencyReport
}

// ── Phase 4 analytics types ───────────────────────────────────────────────────

export interface DailyStatRow {
  day: string              // 'YYYY-MM-DD'
  totalTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  outputTokens: number
  costUsd: number
  sessionCount: number
}

export interface LifetimeStats {
  totalSessions: number
  totalTokens: number
  totalCostUsd: number
  oldestSessionMs: number
  newestSessionMs: number
}

export interface BurnRate {
  tokensPerMinute: number
  costPerHour: number
}

export interface Projection {
  totalTokens: number
  totalCostUsd: number
  remainingMinutes: number
  contextFillPct: number
}

export interface SearchQuery {
  text?: string
  source?: string
  model?: string
  since?: number
  until?: number
  minCostUsd?: number
  orderBy?: 'start_time' | 'cost_usd' | 'total_tokens' | 'duration_ms' | 'errors'
  orderDir?: 'ASC' | 'DESC'
  limit?: number
  offset?: number
}

export type AgentFilter = 'all' | 'copilot' | 'claude_code' | 'codex' | 'opencode' | 'cursor' | 'antigravity' | 'gemini' | 'cline'
// One of media/src/language.ts's LANGUAGE_IDS, or 'all'. Matches a session whose primary OR
// secondary language is that id (see matchesLanguageFilter in state.ts).
export type LanguageFilter = 'all' | SessionLanguage
// 'agent' covers both agent-spawned sub-tasks and non-interactive API calls (sess.initiator
// 'agent' | 'api') — the two were a single visually-indistinguishable gray pill even before this
// type merged them, so the filter now matches what a user could actually tell apart.
export type InitiatorFilter = 'all' | 'user' | 'agent'
export type DataSourceFilter = 'all' | 'otel' | 'log'
export type InsightFilter = 'all' | 'loop' | 'efficiency'
// Freeform — '' means unfiltered (same convention as sessionTextFilter), any other value is a
// live substring search matched against a repo's name, path, and hash (see matchesRepoQuery).
export type WorkspaceFilter = string
// Mirrors WireOutcome (src/cloud/forward/schema.ts) minus 'in-progress', 'reverted' (neither of
// which the local classifier, gitOutcome.ts, produces any more) and 'unknown' — an
// ambiguous/inconclusive outcome has no dedicated filter: those sessions just don't match any of
// these and only show under 'all' (see outcomeToFilterBucket, state.ts).
export type OutcomeFilter = 'all' | 'merged' | 'committed' | 'abandoned'

export interface VsCodeApi {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}

// Insight type used by Recommendations and Efficiency tabs
export interface Insight {
  severity: 'loop-critical' | 'loop-warning' | 'warning' | 'info'
  category: 'loop' | 'efficiency'
  sessionIdx?: number
  title: string
  detail: string
  action: string
  helpId?: string
  /** A paste-ready instruction addressed to the agent (SIGNAL_FORMULAS[type].prompt) — loop
   *  signals only; the efficiency insights' `action` is written for the person. */
  agentPrompt?: string
  _loopType?: LoopSignalType
  /** Why it fired: the measured value against its threshold. Loop insights copy their signal's;
   *  the efficiency checks in Insights.tsx write their own. */
  trigger?: string
  /** The timeline entries that made it fire — listed on the card and highlighted in the trace's
   *  waterfall. Same shape for both kinds of insight. */
  steps?: SignalStep[]
  stepsTotal?: number
  range?: { from: number; to: number; note: string }
}

// Response shape of GET /api/version-check (standalone only — see standalone/versionCheck.ts).
// Hand-duplicated rather than imported: the webview bundle never imports from standalone/.
export interface VersionCheckResponse {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  checkedAt: string | null
  error: string | null
  isService: boolean
  /** Running in the TraceRoost Docker image — update by pulling the image and re-running it. */
  isDocker?: boolean
  /** The desktop app's own collector — update by downloading the new app (recommendedUrl). */
  isDesktop?: boolean
  recommendedCommand: string
  /** A download page to link to instead of a command (the desktop app). */
  recommendedUrl?: string
}

/** 'standalone' — the background/npx service holds the OTLP port (seen from the VS Code
 *  extension's own collector). 'plugin' — the VS Code extension holds it instead (seen from the
 *  background/npx service). 'foreign' — an unrelated, non-TraceRoost process holds it, seen from
 *  either host. `boundPort` is only set when the reporting host fell back to a different port
 *  rather than failing to start (the background service's behavior, via listenWithFallback) —
 *  the port it's actually bound to. */
export type CollectorConflict = {
  owner: 'standalone' | 'plugin' | 'foreign'
  port: number
  boundPort?: number
  /** With `boundPort`: whether agents were moved to it too (the user said yes to agent setup).
   *  False means they still send to `port`. */
  agentsRepointed?: boolean
  /** The installed extension's marketplace id (sent by the VS Code extension, for the uninstall
   *  command); absent from the background/npx service, which can't know it. */
  extensionId?: string
} | null

/** Agents whose settings agent setup changed and that still have to be restarted to pick them up
 *  (the host's src/agentRestart.ts, which this mirrors); null when there are none. `port` is the
 *  OTLP port they were pointed at. */
export type AgentRestartNeeded = {
  port: number
  agents: Array<'claudeCode' | 'codex' | 'copilot'>
} | null

/** Progress of the host's one-time historical log pass at startup (standalone/server.ts's
 *  ingestHistoricalLogs, extension.ts's startBatchedLoad); null when no pass is running. */
export type LogIngestProgress = { done: number; total: number } | null

declare global {
  interface Window {
    acquireVsCodeApi(): VsCodeApi
    __INITIAL_TOOL_CALLS__?: Record<string, number>
    __INITIAL_SESSION_SUMMARY__?: FullSummary | null
    __INITIAL_SESSION_REV__?: number
    __INITIAL_COLLECTOR_CONFLICT__?: CollectorConflict
    __INITIAL_AGENT_SETUP_PENDING__?: boolean
    __INITIAL_AGENT_RESTART__?: AgentRestartNeeded
    __INITIAL_LOG_INGEST__?: LogIngestProgress
    __STANDALONE__?: boolean
    __VERSION__?: string
    /** VS Code only: the traceRoost.showPlanLimits setting. Standalone keeps it in localStorage. */
    __SHOW_PLAN_LIMITS__?: boolean
  }
}
