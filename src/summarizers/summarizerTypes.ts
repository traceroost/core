import { LoopSignal } from '../types'
import type { OneShotStats } from '../oneShotRate'
import type { SessionLanguage, SecondaryLanguage } from '../language'
import type { TraceSkills } from '../claudeSkills'
import type { CaptureGap } from '../captureGaps'

export interface SessionSummaryCard {
  sessionId: string
  traceId: string
  source: 'copilot' | 'claude_code' | 'codex' | 'opencode' | 'cursor' | 'antigravity' | 'gemini' | 'cline'
  dataSource: 'otel' | 'log'
  initiator?: 'user' | 'agent' | 'api'
  conversationId?: string
  /** The git branch the agent recorded for this turn when it ran (Claude Code transcript lines'
   *  `gitBranch`, a Codex rollout's `session_meta.git.branch`) — captured then, not read from the
   *  repo's current HEAD later. Undefined when the source records none. Local only: TraceRoost
   *  Cloud gets just a keyed hash of it (`branch_hash`). */
  gitBranch?: string
  /** Claude Code's own session id (its OTEL `session.id`, and the `sessionId` field of every
   *  transcript line) when known — how an OTEL interaction finds its transcript turn
   *  (claudeTurnJoin.ts). */
  claudeSessionId?: string
  /** Claude OTEL only, never stored: the traces of the background calls (a prompt suggestion, say)
   *  folded into this turn (claudeBackgroundCalls.ts), so a live pass for one of them re-saves it. */
  absorbedTraceIds?: string[]
  /** Codex's own turn id, when this OTEL trace's spans name exactly one (otelTraceKeys.ts). */
  codexTurnId?: string
  // ── Stable trace identity (see src/traceIdentity.ts) ──
  /** True when `sessionId` is a derived key: the source has no turn id of its own (or a Claude
   *  OTEL interaction could not be joined to its transcript turn). Never merged with another
   *  source's card. */
  derived?: boolean
  /** OTEL with usage (3) > full transcript (2) > partial (1) — see traceIdentity.ts. A lower
   *  rank never replaces a higher one for the same key. Inferred when absent. */
  sourceRank?: number
  /** Claude: subagent transcripts folded into this turn (their usage is in its totals). */
  subagentCount?: number
  /** A Claude OTEL card whose transcript join is still on hold (claudeTurnJoin.ts): its
   *  `sessionId` is provisional, so it is shown but not persisted or forwarded yet. */
  keyPending?: boolean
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
  peakContextPerTurn?: number   // max single-turn (input + cacheRead + cacheCreate); undefined for single-turn sessions
  filesWritten: string[]        // files fully written (Write / create_file tools); subset of filesChanged
  /** One-shot/retry edit-pass stats, derived from timeline editDetails. Computed during
   *  summarization (see spanSummarizer.ts), same lifecycle as loopSignals — absent on
   *  synthetic/in-progress cards built before that pass runs. */
  oneShotStats?: OneShotStats
  /** Most common code language among the distinct files this session read/changed — or, with no
   *  code, the kind of file it touched (docs, config, data, assets) — see
   *  src/language.ts's deriveSessionLanguage. Set when the card is built (logReader's _buildCard,
   *  spanSummarizer's summarizeSpans); absent on a row stored before this existed (shown "—"). */
  language?: SessionLanguage
  /** Runner-up in the primary's own tier (code or non-code), or null when only one was touched.
   *  Never `none` or `no_files`. */
  languageSecondary?: SecondaryLanguage | null
  /** Distinct files the agent edited or wrote (filesChanged, counted — code or not). See
   *  src/editStats.ts. Absent on a row stored before change-size tracking. */
  filesChangedCount?: number
  /** Lines the agent's own edit/write tool calls added / removed (src/editStats.ts) — not git
   *  stats. Undefined when the source records no edit contents (unknown, not 0). */
  linesAdded?: number
  linesRemoved?: number
  /** The skills listed to the agent during this turn and the ones it loaded (claudeSkills.ts).
   *  Claude Code transcripts only; undefined when the source logged no listing ("not reported",
   *  never "none"). An OTEL card for the same turn carries none, so it's kept from the transcript
   *  (mergeCardsByKey, database/writer.ts). Local only: TraceRoost Cloud never gets a skill name. */
  skills?: TraceSkills
  /** Where this trace's own record is damaged or cut short (captureGaps.ts): unreadable lines,
   *  steps that never finished, model calls with no token counts. Absent when the capture is
   *  whole, or the source can't tell. Local only for now. */
  captureGaps?: CaptureGap[]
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
  /** The call's API request id (Claude OTEL `request_id`), which its transcript record carries as
   *  `requestId`: how claudeCacheTtl.ts finds the call's cache TTL split, and how mergeCardsByKey
   *  matches a stand-in OTEL turn to its transcript copy, and how a partial OTEL copy is told apart
   *  from its transcript (otelMissedCalls). Stored as timeline_entries.request_id. */
  requestId?: string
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
