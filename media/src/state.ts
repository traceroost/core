import { matchesCaptureFilter, type CaptureFilter } from './captureGaps'
import { signal, computed } from '@preact/signals'
import { calcSessionCost } from './sessionMetrics'
import { formatTraceIdHash } from './hash'
import { LANGUAGE_IDS, type SessionLanguage } from './language'
import { scrollBehavior } from './a11y'
import {
  TRACE_COLUMNS, defaultColumnLayout, parseColumnLayout, layoutFromLegacyShown, visibleColumns,
  setColumnVisible, setColumnWidth, moveColumn, moveColumnTo, moveColumnNextTo, isDefaultColumnLayout, serializeColumnLayout,
  type ColumnLayout, type TraceColumnId,
} from './traceColumns'
import type {
  FullSummary, SessionSummaryCard, TimelineEntry, GitOutcome, FileOutcome, LoopSignal,
  AgentFilter, LanguageFilter, InitiatorFilter, DataSourceFilter, InsightFilter, WorkspaceFilter, OutcomeFilter, VsCodeApi,
  DailyStatRow, LifetimeStats, BurnRate, Projection, ActionLogEntry, CollectorConflict, LogIngestProgress, AgentRestartNeeded,
} from './types'
export type { CollectorConflict } from './types'

// Maximum sessions rendered in any single chart or table
export const CHART_MAX = 25

// ── Time range navigation ─────────────────────────────────────────────────────

export type TimePreset = '1h' | '6h' | '24h' | '7d' | '30d' | 'all' | 'custom'

export interface TimeRange {
  preset: TimePreset
  since?: number   // unix ms — undefined means no lower bound
  until?: number   // unix ms — undefined means now
}

export const TIME_PRESETS: Array<{ id: TimePreset; label: string; ms: number | null }> = [
  { id: '1h',   label: '1h',   ms: 60 * 60_000 },
  { id: '6h',   label: '6h',   ms: 6 * 60 * 60_000 },
  { id: '24h',  label: '24h',  ms: 24 * 60 * 60_000 },
  { id: '7d',   label: '7d',   ms: 7 * 86_400_000 },
  { id: '30d',  label: '30d',  ms: 30 * 86_400_000 },
  { id: 'all',  label: 'All',  ms: null },
  // 'custom' deliberately excluded — it has no fixed lookback ms, and is constructed by
  // makeCustomTimeRange below rather than looked up by id here.
]

export function makeTimeRange(preset: TimePreset): TimeRange {
  const p = TIME_PRESETS.find(t => t.id === preset)!
  if (p.ms === null) return { preset }
  return { preset, since: Date.now() - p.ms }
}

// A user-picked start/end (TimeRangePicker's "Custom range" popover) — either bound may be
// omitted (an open start or an open-ended "through now"), same optionality every other TimeRange
// already allows. rangedSessions/Agents/Export etc. all already branch on `preset === 'all'` vs.
// read `since`/`until` with a fallback, so 'custom' needs no special-casing anywhere downstream.
export function makeCustomTimeRange(since: number | undefined, until: number | undefined): TimeRange {
  return { preset: 'custom', since, until }
}

// Active time range — defaults to 'all' (no time bound, always live)
export const timeRange = signal<TimeRange>({ preset: 'all' })

// DB-queried sessions for the active time range (separate from the Search tab results)
export const rangedSearchResults = signal<SearchResultData | null>(null)

// DB-queried sessions for a full, uncapped Export — rangedSearchResults above is intentionally
// capped to CHART_MAX for chart/table rendering, which is wrong for "export everything matching
// my filters"; this is a dedicated signal so the Export drawer's own uncapped fetch never clobbers
// (or gets clobbered by) the capped view every other tab reads from.
export const exportSearchResults = signal<SearchResultData | null>(null)

// ── Analytics signals ─────────────────────────────────────────────────────────

export const dailyStats = signal<DailyStatRow[]>([])
export const lifetimeStats = signal<LifetimeStats | null>(null)

export interface BurnRateData {
  sessionId: string
  burnRate: BurnRate
  projection: Projection | null
}
export const burnRateData = signal<BurnRateData | null>(null)

export interface SearchResultData {
  sessions: SessionSummaryCard[]
  totalCount: number
  offset: number
}
export const searchResults = signal<SearchResultData | null>(null)

// ── Global session text filter + sort ─────────────────────────────────────────

export type SortKey = 'start_time' | 'total_tokens' | 'duration_ms' | 'errors' | 'prompt' | 'model' | 'source' | 'cost' | 'workspace' | 'turns' | 'outcome' | 'signals' | 'language' | 'lines'
export const sessionTextFilter = signal('')
export const sessionSortKey = signal<SortKey>('start_time')
export const sessionSortDir = signal<'asc' | 'desc'>('desc')

// When set, Sessions tab shows only these session IDs (used by Instructions "View sessions" button
// and by clicking a conversation's colored bar in the Sessions table). evidenceSessionLabel
// describes the reason, shown in the filter banner (e.g. "from instruction suggestion", "from this
// conversation") — set both together; a caller that doesn't set the label falls back to the
// original instruction-suggestion wording, the mechanism's first and, until now, only use.
// evidenceSessionPrompt is optional extra context shown after the label (currently just the
// isolated conversation's first prompt) — null for callers with no single representative prompt
// (e.g. instruction-suggestion evidence, which spans unrelated sessions).
export const evidenceSessionIds = signal<Set<string> | null>(null)

/** "Search whole conversations", beside the Prompt filter: the host also searches each trace's
 *  replies, thinking, tool inputs and results (src/conversationSearch.ts) and answers with the
 *  traces that match; those pass the Prompt filter too. See media/src/conversationSearch.ts. */
export const conversationSearchOn = signal(false)
export interface ConversationMatchView { sessionId: string; kind: string; snippet: string }
/** The host's last answer, for the query text it answered (lower-cased, trimmed). */
export const conversationMatches = signal<{ text: string; bySession: Map<string, ConversationMatchView> } | null>(null)
export const evidenceSessionLabel = signal('from instruction suggestion')
export const evidenceSessionPrompt = signal<string | null>(null)

// ── Set signal helper ─────────────────────────────────────────────────────────

function makeSetSignal<T>() {
  const s = signal<ReadonlySet<T>>(new Set<T>())
  return {
    get value(): ReadonlySet<T> { return s.value },
    peek(): ReadonlySet<T> { return s.peek() },
    has(item: T): boolean { return s.value.has(item) },
    add(item: T): void { const n = new Set(s.value); n.add(item); s.value = n },
    delete(item: T): void { const n = new Set(s.value); n.delete(item); s.value = n },
    toggle(item: T): void { const n = new Set(s.value); n.has(item) ? n.delete(item) : n.add(item); s.value = n },
    clear(): void { s.value = new Set<T>() },
    get size(): number { return s.value.size },
  }
}

// ── Core data signals ─────────────────────────────────────────────────────────

export const sessionSummary = signal<FullSummary | null>(window.__INITIAL_SESSION_SUMMARY__ ?? null)
export const toolCalls = signal<Record<string, number>>(window.__INITIAL_TOOL_CALLS__ ?? {})

// Incremental `update` payload from the extension host — see src/webviewSessionSync.ts, which
// only sends the cards that changed since its last post (and the id order, only when that changed).
export interface SessionDelta {
  upserts: SessionSummaryCard[]
  order?: string[]
  efficiency: FullSummary['efficiency']
  /** Top-level background spans — only the standalone server (standalone/sseSessionSync.ts) has
   *  any; absent means none. */
  backgroundSpans?: FullSummary['backgroundSpans']
}

/** The summary `delta` brings `prev` to, or null when `delta` names a session `prev` doesn't hold
 *  (the caller then asks the host for a full resync). Unchanged cards keep their identity. */
export function applySessionDelta(prev: FullSummary | null, delta: SessionDelta): FullSummary | null {
  if (!prev && !delta.order) return null
  const byId = new Map<string, SessionSummaryCard>()
  for (const s of prev?.sessions ?? []) byId.set(s.sessionId, s)
  for (const s of delta.upserts) byId.set(s.sessionId, s)
  const order = delta.order ?? prev!.sessions.map(s => s.sessionId)
  const sessions: SessionSummaryCard[] = []
  for (const id of order) {
    const s = byId.get(id)
    if (!s) return null
    sessions.push(s)
  }
  return { sessions, backgroundSpans: delta.backgroundSpans ?? [], efficiency: delta.efficiency }
}

// ── Lazy timeline cache: sessionId → loaded timeline entries ──────────────────
// Populated by sessionDetail messages from the extension host.

export const sessionTimelines = signal<Record<string, TimelineEntry[]>>({})

// When each unanswered timeline request went out. Analytics' chart loop and Flow ask during
// render, so without this every re-render re-sent a load (a SQLite read, or an HTTP fetch in
// standalone) for every session still loading. A request with no answer after
// TIMELINE_RETRY_MS (a failed fetch is never answered) may be sent again.
const timelineRequestedAt = new Map<string, number>()
const TIMELINE_RETRY_MS = 10_000

/** Ask the host for a session's timeline once, unless it's loaded or a request is in flight. */
export function requestSessionTimeline(sessionId: string): void {
  if (!vscode || sessionTimelines.peek()[sessionId] !== undefined) return
  const at = timelineRequestedAt.get(sessionId)
  const now = Date.now()
  if (at !== undefined && now - at < TIMELINE_RETRY_MS) return
  timelineRequestedAt.set(sessionId, now)
  vscode.postMessage({ type: 'loadSessionDetail', sessionId })
}

/** A timeline arrived (sessionDetail): store it and clear its in-flight request. */
export function receiveSessionTimeline(sessionId: string, timeline: TimelineEntry[]): void {
  timelineRequestedAt.delete(sessionId)
  sessionTimelines.value = { ...sessionTimelines.value, [sessionId]: timeline }
}

// Lazy git-outcome cache: sessionId → classification, or null once fetched but not applicable
// (no git repo, no changed files, etc). Absent key = not yet requested. See gitOutcome.ts.
export const gitOutcomes = signal<Record<string, GitOutcome | null>>({})

// The two post-hoc signals (hallucinated_import, failed_check_submission — src/sessionRiskSignals.ts)
// aren't in a card's loopSignals: the host computes them on demand and sends them with a session's
// git outcome. sessionId → what it last sent. Absent key = never sent (or sent as "can't tell").
export const riskSignals = signal<Record<string, LoopSignal[]>>({})

/** A session's own loop signals plus any post-hoc risk signals received for it — what the Sig
 *  column and the expanded trace's Insights show. A type already in loopSignals isn't added twice. */
export function sessionSignals(sess: SessionSummaryCard): LoopSignal[] {
  const extra = riskSignals.value[sess.sessionId]
  const own = sess.loopSignals ?? []
  if (!extra || extra.length === 0) return own
  const have = new Set(own.map(s => s.type))
  return [...own, ...extra.filter(s => !have.has(s.type))]
}

// Sessions the host has told us are "deferred" — still inside their active-session grace window
// (reconciliationService.ts's ACTIVE_GRACE_MS), so no git classification has run or will run for
// them yet. Kept separate from `gitOutcomes` (which means "resolved, here's the answer") so the
// Outcome filter's "resolving N outcomes" spinner — meant to reflect actual git CLI work in
// progress, see GitCommandStatusBar — doesn't count a session that's simply waiting out a timer
// with no git subprocess running. Cleared once a real `gitOutcome` reply lands for the session.
export const deferredGitOutcomeSessionIds = makeSetSignal<string>()

// Live snapshot of `git` command lines currently in flight on the host, pushed unsolicited by a
// `runningGitCommands` message (gitOutcome.ts's onRunningGitCommandsChanged) — feeds the status
// line under the Outcome filter's "resolving N outcomes" spinner. Empty when nothing is running.
export const runningGitCommands = signal<string[]>([])

// action-log.md: persistent history of every shell command TraceRoost's host has run (git or
// otherwise), newest last — pushed unsolicited by an `actionLog` message (actionLog.ts's
// onActionLogChanged), including once up front when the panel/tab first connects. Unlike
// `runningGitCommands` above, this survives past the moment each command finishes. Feeds the Log
// panel, not the in-flight status line.
export const actionLog = signal<ActionLogEntry[]>([])

// FileOutcome (this session's overall git classification) → the coarser Outcome filter bucket, or
// null when there's nothing to filter on ('ambiguous', or "not applicable" — a null GitOutcome).
// A null bucket never equals any pill's value, so those sessions simply don't match a specific
// Outcome filter and only appear under 'all'.
function outcomeToFilterBucket(overall: FileOutcome | null): Exclude<OutcomeFilter, 'all'> | null {
  if (overall === 'merged') return 'merged'
  if (overall === 'committed') return 'committed'
  if (overall === 'abandoned') return 'abandoned'
  return null
}

// Same best-to-worst ordering as OUTCOME_META's own entries (Sessions.tsx) — 'merged' outranks
// 'committed' outranks 'abandoned'. 'ambiguous' and a not-yet-resolved/not-applicable (null)
// outcome both sort last, below every resolved outcome, since there's nothing to rank them by.
const OUTCOME_RANK: Partial<Record<FileOutcome, number>> = { merged: 3, committed: 2, abandoned: 1 }
function outcomeRank(overall: FileOutcome | null | undefined): number {
  if (!overall) return -1
  return OUTCOME_RANK[overall] ?? 0
}

// Worst-first score for the Signals column: any critical signal outranks any number of warnings,
// then more signals outranks fewer — same "most/worst first" reading as the errors/tokens sorts.
function signalsScore(signals: LoopSignal[] | undefined): number {
  if (!signals || signals.length === 0) return 0
  let critical = 0
  for (const s of signals) if (s.severity === 'critical') critical++
  return critical * 1000 + signals.length
}

// Sessions requestGitOutcomesFor has scheduled or posted a `getGitOutcomes` batch for and the host hasn't
// answered yet (with `gitOutcome` or `gitOutcomeDeferred` — App.tsx calls gitOutcomeRequestSettled
// on either), mapped to when they were requested. Every `update` re-calls requestGitOutcomesFor
// with every session; without this, each one re-requested everything still unresolved and started
// another overlapping staggered chain. An entry older than GIT_OUTCOME_REQUEST_EXPIRY_MS no longer
// blocks a new request, so a reply that never comes can't strand a session unrequested for good.
const gitOutcomeRequestsInFlight = new Map<string, number>()
const GIT_OUTCOME_REQUEST_EXPIRY_MS = 60_000

function gitOutcomeRequestInFlight(sessionId: string, now: number): boolean {
  const at = gitOutcomeRequestsInFlight.get(sessionId)
  return at !== undefined && now - at < GIT_OUTCOME_REQUEST_EXPIRY_MS
}

/** The host answered `sessionId`'s git-outcome request — a later requestGitOutcomesFor may ask
 *  again if it's still unresolved (a deferred session is re-asked on the next update). */
export function gitOutcomeRequestSettled(sessionId: string): void {
  gitOutcomeRequestsInFlight.delete(sessionId)
}

export function requestGitOutcomesFor(sessions: SessionSummaryCard[]): void {
  const cache = gitOutcomes.peek()
  const now = Date.now()
  const pending = sessions.filter(s => cache[s.sessionId] === undefined && !gitOutcomeRequestInFlight(s.sessionId, now))
  if (pending.length === 0) return
  postGitOutcomeRequests(pending)
}

function postGitOutcomeRequests(pending: SessionSummaryCard[]): void {
  // A session with no changed files is "not applicable" — resolve it locally, same verdict
  // classifySessionOutcome itself would reach, without a round trip to the host.
  const immediate: Record<string, null> = {}
  const needsFetch: SessionSummaryCard[] = []
  for (const s of pending) {
    if (s.filesChanged.length === 0) immediate[s.sessionId] = null
    else needsFetch.push(s)
  }
  if (Object.keys(immediate).length > 0) {
    gitOutcomes.value = { ...gitOutcomes.value, ...immediate }
  }

  if (!vscode) return
  const requestedAt = Date.now()
  for (const s of needsFetch) gitOutcomeRequestsInFlight.set(s.sessionId, requestedAt)
  vscode.postMessage({ type: 'getGitOutcomes', sessionIds: needsFetch.map(s => s.sessionId) })
}

// `hash` is the same one traceroost-cloud shows in its own Repo column (repoKey.ts's repoHash).
// `name` is the git repo root's own basename, prefixed with its parent folder's name where one
// exists (e.g. "traceroost/core") — resolved through git rather than read off the workspace path,
// which may be a subfolder of the repo (or, with multiple worktrees/clones, a differently-named
// checkout of it) — see dashboardPanel.ts's sendRepoHash. `githubUrl` is the `origin` remote
// normalized to `https://github.com/owner/repo`, or null if there's no remote or it isn't on
// github.com — local-only (repoRemote.ts), never sent to traceroost-cloud, unlike `hash`. `hash` is
// null in the core edition (no cloud to match against — see src/cloudBridge.ts's describeRepo).
export interface RepoInfo { name: string; hash: string | null; githubUrl: string | null }

// Lazy repo-info cache: workspace path → RepoInfo, or null once fetched but ungrouped (not a repo,
// shallow clone, no root commit). Absent key = not yet requested. There are only ever a handful of
// distinct workspaces open at once (unlike sessions), so unlike git outcomes this is cheap to
// request for every one of them up front — no cap/stagger needed.
export const repoInfo = signal<Record<string, RepoInfo | null>>({})

export function requestRepoHash(workspace: string): void {
  if (!workspace || repoInfo.peek()[workspace] !== undefined || !vscode) return
  vscode.postMessage({ type: 'getRepoHash', workspace })
}

// ── UI control signals ────────────────────────────────────────────────────────

// Focused session — set by clicking any session in any view.
// Traces and Flow auto-open to it; a context bar shows it across all tabs.
export const focusedSessionId = signal<string | null>(null)

// sessionLimit scopes how many recent sessions feed Alerts/Charts/Cost/Automation's analysis
// (see displaySessions below) — a data-scoping concept, unrelated to the Sessions table's own
// pagination (sessionsPageSize/sessionsPage, defined further down), which only controls how many
// rows render at once and never excludes a session from any other tab's analysis.
export const sessionLimit = signal(25)
export const selectedAgentFilter = signal<AgentFilter>('all')
// Language filter (filter bar, next to Agent). Applied wherever the agent filter is.
export const languageFilter = signal<LanguageFilter>('all')

/** A session matches a language filter when that language is its primary or its secondary — so
 *  "Python" finds every session that worked in Python, not only those where it came out on top.
 *  A row stored before language tracking existed (no `language`) matches only 'all'. */
export function matchesLanguageFilter(s: Pick<SessionSummaryCard, 'language' | 'languageSecondary'>, filter: LanguageFilter): boolean {
  if (filter === 'all') return true
  return s.language === filter || (s.languageSecondary ?? null) === filter
}
export const initiatorFilter = signal<InitiatorFilter>('all')
export const dataSourceFilter = signal<DataSourceFilter>('all')
// Partial capture filter (captureGaps.ts): leave damaged traces out of every count, or show only them.
export const captureFilter = signal<CaptureFilter>('all')
export const insightFilter = signal<InsightFilter>('all')
export const workspaceFilter = signal<WorkspaceFilter>('')
// The one real folder open in this VS Code window (dashboardPanel.ts's 'update' message,
// vscode.workspace.workspaceFolders[0]) — null until the first message arrives, or if no folder
// is open. Distinct from workspaceFilter above (a freeform search box that can match any
// historical repo's sessions): this is what Apply/getInstructionFiles actually write to, so
// Instructions.tsx scopes its evidence and applied/dismissed state to this, not the search box.
// Always null in the standalone dashboard, which has no "open folder": its Instructions tab covers
// every repo in the recorded sessions instead, one group per repo (see Instructions.tsx).
export const currentWorkspace = signal<string | null>(null)
export const outcomeFilter = signal<OutcomeFilter>('all')
export const activeTab = signal('sessions')
// The Settings drawer (App.tsx's ConfigPanel) and the Alerts panel (AlertsPanel.tsx, opened from
// the header bell) with its current tab — here rather than in App.tsx so a tab (Alerts' "View
// trace", an empty state's "Set up agents") can close or open them.
export const configOpen = signal(false)
export type AlertsPanelTab = 'active' | 'configure'
export const alertsOpen = signal(false)
export const alertsPanelTab = signal<AlertsPanelTab>('active')
// The filter bar's "Filters (n)" popover (App.tsx's FiltersControl), and a field inside it to
// focus when it opens — set by a caller that sends the user to one filter (the Advisor's "Choose
// repo"), cleared once used.
export const filtersOpen = signal(false)
export const filtersFocusField = signal<string | null>(null)

// ── Links into Traces ────────────────────────────────────────────────────────
// Every link from elsewhere in the dashboard to a trace, or to a set of traces, goes through one of
// these two, so the Traces side of each link (turning to the right page, opening the row) is
// written and tested once. src/test/media/traceLinks.test.ts fails if a tab opens Traces any other
// way; tests/ux/traceLinks.spec.ts clicks each link with its trace past the first page.

/** Opens one trace in the Traces tab, expanded and scrolled into view, on whichever page holds it
 *  (Sessions.tsx turns to it). A caller showing a drawer over the tabs closes it first. */
export function openTrace(sessionId: string): void {
  focusedSessionId.value = sessionId
  activeTab.value = 'sessions'
}

/** Opens the Traces tab showing just these traces (the evidence view, with a banner naming
 *  `label` and a clear button), from their first page, like any other change of filter. */
export function showTraces(ids: Iterable<string>, label: string, prompt: string | null = null): void {
  sessionsPage.value = 0
  evidenceSessionIds.value = new Set(ids)
  evidenceSessionLabel.value = label
  evidenceSessionPrompt.value = prompt
  activeTab.value = 'sessions'
}
// The Export and Import drawers (tabs/Export.tsx, tabs/Import.tsx). Export opens from the Traces
// filter row; Import from Settings, a file dropped anywhere on the dashboard, or the host's
// `switchTab` 'import'. `importDroppedFile` hands a dropped file to the Import drawer, which
// previews it and clears this.
export const exportOpen = signal(false)
export const importOpen = signal(false)
export const importDroppedFile = signal<File | null>(null)

// ── Ingestion settings ────────────────────────────────────────────────────────

export const enableOtelIngestion = signal(true)
export const enableLogIngestion = signal(true)
export const otlpPort = signal(4318)

// Set when this host's own OTLP collector lost the port to (or, for the background/npx service,
// fell back away from it because of) another TraceRoost host or an unrelated app — never for
// another VS Code window running this same extension, which is expected and shares one database.
// The VS Code extension sets this via dashboardPanel.ts's 'update' message; the background/npx
// service inlines it as window.__INITIAL_COLLECTOR_CONFLICT__ (read here, at init, the same way
// __INITIAL_SESSION_SUMMARY__ is) and also broadcasts it over SSE as an 'update' message for tabs
// already open when the (async) port-owner probe resolves. Drives a persistent top-of-window
// banner (see CollectorConflictBanner in App.tsx) rather than a one-time toast, since a whole
// session's worth of OTel data can silently go to the wrong place.
export const collectorConflict = signal<CollectorConflict>(window.__INITIAL_COLLECTOR_CONFLICT__ ?? null)

// Whether to ask the user, in the dashboard, to set up their coding agents (src/agentSetupConsent.ts)
// — only the background/npx service sets it, inlined as window.__INITIAL_AGENT_SETUP_PENDING__ and
// updated over SSE; VS Code asks with a notification instead. Drives AgentSetupBanner in App.tsx.
export const agentSetupPending = signal<boolean>(window.__INITIAL_AGENT_SETUP_PENDING__ === true)

// Agents that still have to be restarted after agent setup changed their settings (the host's
// src/agentRestart.ts). The background/npx service inlines it as window.__INITIAL_AGENT_RESTART__
// and broadcasts changes over SSE; the VS Code extension sends it with its 'update' messages.
// Drives AgentRestartBanner in App.tsx: each agent drops off once the host hears from it.
export const agentRestartNeeded = signal<AgentRestartNeeded>(window.__INITIAL_AGENT_RESTART__ ?? null)

// The host's startup log pass, inlined as window.__INITIAL_LOG_INGEST__ and then updated by
// 'logIngest' messages as it runs (SSE on the background/npx service, postMessage in VS Code) — drives LogIngestBanner in App.tsx, so a large history shows
// sessions filling in with a progress bar rather than a page that looks empty or stuck.
export const logIngestProgress = signal<LogIngestProgress>(window.__INITIAL_LOG_INGEST__ ?? null)

export type OtelReconfigureResult = {
  claudeCode: { changed: boolean; error?: string }
  codex: { changed: boolean; error?: string }
  copilot: { changed: boolean; error?: string }
} | { error: string }
export const otelReconfigureResult = signal<OtelReconfigureResult | null>(null)

// ── Set-based signals ─────────────────────────────────────────────────────────

export const ignoredInsightKeys = makeSetSignal<string>()

// ── VS Code API handle ────────────────────────────────────────────────────────

export let vscode: VsCodeApi | null = null
export function setVscode(api: VsCodeApi): void { vscode = api }

// ── Theme preference (standalone only — the VS Code webview always follows the
//    IDE's own theme, so this signal/attribute is simply never touched there) ──

export type ThemePreference = 'system' | 'dark' | 'light'

const THEME_STORAGE_KEY = 'traceroost-theme'

function readStoredTheme(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY)
    if (v === 'dark' || v === 'light' || v === 'system') return v
  } catch { /* localStorage unavailable (private browsing, blocked) — fall back to system */ }
  return 'system'
}

function applyThemeAttribute(pref: ThemePreference): void {
  const root = document.documentElement
  if (pref === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', pref)
}

export const themePreference = signal<ThemePreference>(readStoredTheme())

// Mirrors the anti-flash inline script in standalone/server.ts's <head> — that script sets the
// attribute before first paint using the same localStorage key; this keeps the signal (and any
// future change via setThemePreference) in sync with it rather than a second, divergent source.
applyThemeAttribute(themePreference.value)

export function setThemePreference(pref: ThemePreference): void {
  themePreference.value = pref
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref)
  } catch { /* localStorage unavailable — preference just won't survive a reload */ }
  applyThemeAttribute(pref)
}

// ── Sessions table pagination (both VS Code and standalone — no built-in equivalent to defer to
//    in either context, unlike theme) ──────────────────────────────────────────

// Rendering every matching trace as its own live component with no cap is what made the table
// unusable on a long history — fine at hundreds, unbounded past that, and the one time
// range ("All") most likely to be selected had no cap at all, so the table is paged.
//
// The default, "Fit", is as many rows as fit between the table's header and its pager in the
// space the tab has (measured by Sessions.tsx), so a page fills the window exactly: no empty band
// under the table and no scrolling to reach the pager. A fixed 20 left a gap in a tall window (the
// desktop app's in particular) and a scrollbar in a short one. The fixed sizes stay for anyone who
// wants a set number per page, and a stored choice from before "Fit" existed is kept.
export const SESSIONS_PAGE_SIZE_OPTIONS = [20, 50, 100, 250, 500] as const
export type SessionsPageSizeChoice = number | 'fit'
const DEFAULT_SESSIONS_PAGE_SIZE: SessionsPageSizeChoice = 'fit'
const SESSIONS_PAGE_SIZE_STORAGE_KEY = 'traceroost-sessions-page-size'
/** Fit never shows fewer than this, so a short VS Code panel still shows a useful page (it scrolls). */
export const MIN_FIT_ROWS = 5
/** Rows assumed until the table has been measured once. */
const UNMEASURED_FIT_ROWS = 20

export function parseSessionsPageSizeChoice(raw: string | null | undefined): SessionsPageSizeChoice | undefined {
  if (raw === 'fit') return 'fit'
  const v = Number(raw)
  return SESSIONS_PAGE_SIZE_OPTIONS.includes(v as typeof SESSIONS_PAGE_SIZE_OPTIONS[number]) ? v : undefined
}

function readStoredSessionsPageSize(): SessionsPageSizeChoice {
  try {
    return parseSessionsPageSizeChoice(localStorage.getItem(SESSIONS_PAGE_SIZE_STORAGE_KEY)) ?? DEFAULT_SESSIONS_PAGE_SIZE
  } catch { /* localStorage unavailable — fall back to the default every load */ }
  return DEFAULT_SESSIONS_PAGE_SIZE
}

/** What the user picked: a fixed number, or 'fit'. */
export const sessionsPageSizeChoice = signal<SessionsPageSizeChoice>(readStoredSessionsPageSize())
/** How many rows fit right now; only used while the choice is 'fit'. Set by Sessions.tsx. */
export const fitPageSize = signal<number>(UNMEASURED_FIT_ROWS)
/** The page size in effect. */
export const sessionsPageSize = computed(() => {
  const choice = sessionsPageSizeChoice.value
  return choice === 'fit' ? fitPageSize.value : choice
})

export function setSessionsPageSize(choice: SessionsPageSizeChoice): void {
  sessionsPageSizeChoice.value = choice
  sessionsPage.value = 0  // changing page size mid-browse would otherwise land on a confusing offset
  try {
    localStorage.setItem(SESSIONS_PAGE_SIZE_STORAGE_KEY, String(choice))
  } catch { /* localStorage unavailable — preference just won't survive a reload */ }
}

// ── Traces table: columns ─────────────────────────────────────────────────────

/** Which Traces table columns show and in what order (traceColumns.ts), kept per device. The old
 *  on/off list ('traceroost-trace-columns') is read once, when no layout has been saved yet. */
const TRACE_COLUMN_LAYOUT_STORAGE_KEY = 'traceroost-trace-column-layout'
const LEGACY_TRACE_COLUMNS_STORAGE_KEY = 'traceroost-trace-columns'

function readStoredTraceColumnLayout(): ColumnLayout {
  try {
    const raw = localStorage.getItem(TRACE_COLUMN_LAYOUT_STORAGE_KEY)
    if (raw) return parseColumnLayout(TRACE_COLUMNS, raw)
    return layoutFromLegacyShown(localStorage.getItem(LEGACY_TRACE_COLUMNS_STORAGE_KEY)) ?? defaultColumnLayout(TRACE_COLUMNS)
  } catch { return defaultColumnLayout(TRACE_COLUMNS) }
}

export const traceColumnLayout = signal<ColumnLayout>(readStoredTraceColumnLayout())

/** The columns the layout shows, in order. Repo, Outcome and Limit are further left out when there
 *  is nothing to put in them (Sessions.tsx). */
export const shownTraceColumns = computed<readonly TraceColumnId[]>(() => visibleColumns(traceColumnLayout.value))

export function setTraceColumnLayout(next: ColumnLayout): void {
  traceColumnLayout.value = next
  // A hidden column can't show which way it sorts: go back to the default order.
  const sorted = TRACE_COLUMNS.find(c => c.sortKey === sessionSortKey.value)
  if (sorted && next.hidden.includes(sorted.id)) {
    sessionSortKey.value = 'start_time'
    sessionSortDir.value = 'desc'
    sessionsPage.value = 0
  }
  try {
    if (isDefaultColumnLayout(TRACE_COLUMNS, next)) localStorage.removeItem(TRACE_COLUMN_LAYOUT_STORAGE_KEY)
    else localStorage.setItem(TRACE_COLUMN_LAYOUT_STORAGE_KEY, serializeColumnLayout(next))
    localStorage.removeItem(LEGACY_TRACE_COLUMNS_STORAGE_KEY)
  } catch { /* localStorage unavailable: the choice just won't survive a reload */ }
}

export function setTraceColumnShown(id: TraceColumnId, shown: boolean): void {
  setTraceColumnLayout(setColumnVisible(TRACE_COLUMNS, traceColumnLayout.value, id, shown))
}

export function moveTraceColumn(id: TraceColumnId, delta: -1 | 1): void {
  setTraceColumnLayout(moveColumn(traceColumnLayout.value, id, delta))
}

export function moveTraceColumnTo(id: TraceColumnId, index: number): void {
  setTraceColumnLayout(moveColumnTo(traceColumnLayout.value, id, index))
}

/** A column's dragged width in pixels, or null for its default width. */
export function setTraceColumnWidth(id: TraceColumnId, px: number | null): void {
  setTraceColumnLayout(setColumnWidth(TRACE_COLUMNS, traceColumnLayout.value, id, px))
}

/** Drops a dragged header just before or after another. */
export function moveTraceColumnNextTo(id: TraceColumnId, target: TraceColumnId, side: 'before' | 'after'): void {
  setTraceColumnLayout(moveColumnNextTo(traceColumnLayout.value, id, target, side))
}

export function resetTraceColumns(): void {
  setTraceColumnLayout(defaultColumnLayout(TRACE_COLUMNS))
}

/**
 * How many rows of `rowHeight` fit in `available` pixels, never fewer than MIN_FIT_ROWS.
 * Undefined when there is nothing sensible to measure yet (no row rendered, a hidden tab).
 */
export function rowsThatFit(available: number, rowHeight: number): number | undefined {
  if (!(rowHeight > 0) || !Number.isFinite(available)) return undefined
  return Math.max(MIN_FIT_ROWS, Math.floor(available / rowHeight))
}

/**
 * Record a new fitted page size. A resize keeps the user looking at the same traces: the page
 * becomes the one holding the open trace, when it's on the page they were looking at, or else the
 * first row they could see, rather than jumping back to page 1. The open trace matters most just
 * after a trace is opened from another tab: the first measurement lands after the table has
 * turned to that trace's page, and anchoring on the first row could push the trace off it.
 */
export function setFitPageSize(rows: number): void {
  const old = fitPageSize.value
  if (rows === old) return
  if (sessionsPageSizeChoice.value === 'fit') {
    const first = sessionsPage.value * old
    const focused = focusedSessionId.peek()
    const at = focused ? filteredSessions.peek().findIndex(s => s.sessionId === focused) : -1
    const anchor = at >= first && at < first + old ? at : first
    sessionsPage.value = Math.floor(anchor / rows)
  }
  fitPageSize.value = rows
}

/**
 * The page that holds `sessionId` in the Traces table's current order, or undefined when it isn't
 * in the table (filtered out). Used to turn to a trace opened from another tab.
 */
export function pageOfSession(sessionId: string): number | undefined {
  const at = filteredSessions.peek().findIndex(s => s.sessionId === sessionId)
  return at < 0 ? undefined : Math.floor(at / sessionsPageSize.peek())
}

// Current page, 0-indexed. Deliberately not persisted — always start back at the most recent
// sessions on reload, and reset it (see Sessions.tsx) whenever the underlying filtered list
// changes shape, rather than leaving the user stranded on a now-out-of-range page.
export const sessionsPage = signal(0)

/** Shared by Sessions.tsx (the table itself) and App.tsx's SearchFilterBar (the compact Prev/Next
 *  next to the filter row) so both always agree on the current page and page count — clamps
 *  locally rather than writing back into the signal, so loosening a filter later makes a
 *  previously out-of-range page valid again on its own. */
export function getSessionsPagination(totalCount: number): { page: number; totalPages: number; pageSize: number } {
  const pageSize = sessionsPageSize.value
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  const page = Math.min(sessionsPage.value, totalPages - 1)
  return { page, totalPages, pageSize }
}

// ── Navigation helpers ────────────────────────────────────────────────────────

// Analytics and Advisor each show one view at a time, picked from their left menu (ViewNav.tsx).
// The ids and order match cloud's `?view=` values on its Analytics and Advisor pages, so the two
// products stay one structure. The chosen view is remembered per viewer across reloads (a
// convenience only: storage can be unavailable, and then each tab opens on its first view).
export const ANALYTICS_VIEWS = ['cost', 'output', 'efficiency', 'agents'] as const
export const ADVISOR_VIEWS = ['recommendations', 'instructions', 'results'] as const
export type AnalyticsView = typeof ANALYTICS_VIEWS[number]
export type AdvisorView = typeof ADVISOR_VIEWS[number]

function readView<T extends string>(key: string, views: readonly T[]): T {
  try {
    const v = localStorage.getItem(key)
    if (v && (views as readonly string[]).includes(v)) return v as T
  } catch { /* storage unavailable: first view */ }
  return views[0]
}
function writeView(key: string, view: string): void {
  try { localStorage.setItem(key, view) } catch { /* storage unavailable: not remembered */ }
}

const ANALYTICS_VIEW_KEY = 'traceroost-analytics-view'
const ADVISOR_VIEW_KEY = 'traceroost-advisor-view'
export const analyticsView = signal<AnalyticsView>(readView(ANALYTICS_VIEW_KEY, ANALYTICS_VIEWS))
export const advisorView = signal<AdvisorView>(readView(ADVISOR_VIEW_KEY, ADVISOR_VIEWS))

export function isAnalyticsView(v: unknown): v is AnalyticsView {
  return typeof v === 'string' && (ANALYTICS_VIEWS as readonly string[]).includes(v)
}
export function isAdvisorView(v: unknown): v is AdvisorView {
  return typeof v === 'string' && (ADVISOR_VIEWS as readonly string[]).includes(v)
}

export function setAnalyticsView(view: AnalyticsView): void {
  analyticsView.value = view
  writeView(ANALYTICS_VIEW_KEY, view)
}
export function setAdvisorView(view: AdvisorView): void {
  advisorView.value = view
  writeView(ADVISOR_VIEW_KEY, view)
}

/** Switches to the Analytics tab on one of its views. */
export function goToAnalytics(view: AnalyticsView): void {
  setAnalyticsView(view)
  activeTab.value = 'analytics'
}
/** Switches to the Advisor tab (id 'patterns') on one of its views. */
export function goToAdvisor(view: AdvisorView): void {
  setAdvisorView(view)
  activeTab.value = 'patterns'
}


export function goToHelp(anchor: string): void {
  activeTab.value = 'help'
  setTimeout(() => {
    const el = document.getElementById(anchor)
    if (el) el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  }, 80)
}

// ── Color palette ─────────────────────────────────────────────────────────────

export const COLORS = [
  '#4fc3f7', '#81c784', '#ffb74d', '#e57373', '#ba68c8', '#4dd0e1',
  '#fff176', '#a1887f', '#90a4ae', '#f06292', '#aed581', '#7986cb',
]

// ── Workspace helpers ─────────────────────────────────────────────────────────

export function shortWorkspaceName(ws: string): string {
  if (!ws) return 'Unknown project'
  const parts = ws.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0) return ws
  if (parts.length === 1) return parts[0]
  return parts.slice(-2).join('/')
}

// Freeform repo search — matches a workspace's git-derived repo name and hash (repoInfo, once
// resolved), or falls back to the raw workspace path (before repoInfo arrives, or when the
// workspace isn't a keyable git repo). Substring, case-insensitive — same convention as
// sessionTextFilter's own prompt search.
export function matchesRepoQuery(ws: string, query: string, info: Record<string, RepoInfo | null>): boolean {
  const q = query.toLowerCase()
  const entry = info[ws]
  if (entry) return entry.name.toLowerCase().includes(q) || (entry.hash?.toLowerCase().includes(q) ?? false)
  return ws.toLowerCase().includes(q)
}

// The name to actually show for a workspace — its git repo root's own basename (repoInfo) once
// resolved, with its hash appended in parentheses, truncated to 4 characters (shorter than
// traceroost-cloud's own `hash.slice(0, 10)` in its Repo column — there's more room to spare there
// than in this table's narrower Repo column). Falls back to a path-derived guess
// (shortWorkspaceName) until the hash resolves, or permanently if it isn't a keyable git repo.
// Prefer this over shortWorkspaceName directly anywhere a repo name is displayed, so two sessions
// recorded from different subfolders of the same repo always show the same name.
export function repoDisplayName(ws: string, info: Record<string, RepoInfo | null>): string {
  const entry = info[ws]
  if (!entry) return shortWorkspaceName(ws)
  return entry.hash ? `${entry.name} (${entry.hash.slice(0, 4)}…)` : entry.name
}

// The repo cell's hover title's first line — the GitHub URL when the repo's `origin` remote
// resolved to one, since that's more useful to click into than the bare name repoDisplayName
// shows in the cell itself. Falls back to repoDisplayName's "name (hash)" form for a repo with no
// GitHub remote (GitLab/Bitbucket/local-only) or before the lookup has resolved.
export function repoTooltipName(ws: string, info: Record<string, RepoInfo | null>): string {
  const entry = info[ws]
  return entry?.githubUrl ?? repoDisplayName(ws, info)
}

// ── Derived (computed) signals ─────────────────────────────────────────────────

export const availableWorkspaces = computed<string[]>(() => {
  const all = sessionSummary.value?.sessions ?? []
  const paths = new Set(all.map(s => s.workspace ?? ''))
  return [...paths].sort((a, b) =>
    shortWorkspaceName(a).localeCompare(shortWorkspaceName(b), undefined, { sensitivity: 'base' })
  )
})

// Whether any trace has a workspace at all — the Traces table's Outcome column needs one to
// classify against git. Unlike the Repo column (availableWorkspaces.length > 1, since with a
// single repo there's nothing to tell apart), a single repo is exactly where outcomes matter.
export const hasAnyWorkspace = computed<boolean>(() => availableWorkspaces.value.some(ws => ws !== ''))

// Languages the Language dropdown offers: only those at least one loaded trace has (primary or
// secondary), in allowlist order. Read from every loaded trace, not the filtered set, so picking
// a language never hides the others from the dropdown. A selected language stays listed even if
// no trace carries it any more, so the control never shows a value it has no option for.
export const availableLanguages = computed<SessionLanguage[]>(() => {
  const seen = new Set<string>()
  for (const s of sessionSummary.value?.sessions ?? []) {
    if (s.language) seen.add(s.language)
    if (s.languageSecondary) seen.add(s.languageSecondary)
  }
  const selected = languageFilter.value
  if (selected !== 'all') seen.add(selected)
  return LANGUAGE_IDS.filter(id => seen.has(id))
})

// Agents the Agent filter offers pills for, mirroring availableLanguages: only agents at least
// one loaded trace has (`source`), in the pill order (AGENT_FILTER_ORDER). Read from every loaded
// trace, not the filtered set, so picking an agent never hides the others. A selected agent stays
// listed even if no trace carries it any more (it can also arrive from the extension's setFilter),
// so the pills never hide the active filter. 'All' is not listed here — it is always offered.
export const AGENT_FILTER_ORDER: readonly Exclude<AgentFilter, 'all'>[] = ['copilot', 'claude_code', 'codex', 'opencode', 'cursor', 'antigravity', 'gemini', 'cline']

// Agents at least one loaded trace has, in pill order. Per-agent UI (threshold inputs, the Agents
// comparison, instruction files) lists only these: someone who only runs Claude Code shouldn't
// wade through Copilot, Codex, OpenCode and Cursor rows. Empty before any trace is loaded.
export const agentsInUse = computed<Exclude<AgentFilter, 'all'>[]>(() => {
  const seen = new Set<string>()
  for (const s of sessionSummary.value?.sessions ?? []) {
    if (s.source) seen.add(s.source)
  }
  return AGENT_FILTER_ORDER.filter(id => seen.has(id))
})

export const availableAgents = computed<Exclude<AgentFilter, 'all'>[]>(() => {
  const seen = new Set<string>(agentsInUse.value)
  const selected = selectedAgentFilter.value
  if (selected !== 'all') seen.add(selected)
  return AGENT_FILTER_ORDER.filter(id => seen.has(id))
})

// Whether the Agent pill row is worth showing. With one agent (or none) holding data there is
// nothing to choose between — "All" and that agent are the same set — so the row is hidden.
// The exception is a selected agent: the row then stays (All + the selection, plus any agent with
// data) so the active filter is visible and can be cleared where it was set. That covers a
// filter picked before the other agents' traces were dropped, or one set by the extension.
export const showAgentFilter = computed<boolean>(() =>
  selectedAgentFilter.value !== 'all' || availableAgents.value.length > 1)

export const agentFilteredSessions = computed<SessionSummaryCard[]>(() => {
  let all = sessionSummary.value?.sessions ?? []
  const filter = selectedAgentFilter.value
  if (filter !== 'all') all = all.filter(s => s.source === filter)
  const lang = languageFilter.value
  if (lang !== 'all') all = all.filter(s => matchesLanguageFilter(s, lang))
  const dsFilter = dataSourceFilter.value
  if (dsFilter !== 'all') all = all.filter(s => (s.dataSource ?? 'otel') === dsFilter)
  const capFilter = captureFilter.value
  if (capFilter !== 'all') {
    const now = Date.now()
    all = all.filter(s => matchesCaptureFilter(s, capFilter, now))
  }
  const wsFilter = workspaceFilter.value.trim()
  if (wsFilter !== '') {
    const info = repoInfo.value
    all = all.filter(s => matchesRepoQuery(s.workspace ?? '', wsFilter, info))
  }
  return all
})

export const displaySessions = computed<SessionSummaryCard[]>(() => {
  const all = agentFilteredSessions.value
  const limit = sessionLimit.value
  if (limit >= all.length) return all
  return all.slice(0, limit)   // sessions are newest-first; take the first N (most recent)
})

// Sessions scoped to the active time range + agent filter.
// Live/All → in-memory displaySessions.
// Bounded preset → merge DB results with in-memory sessions that fall in the window
// so that sessions not yet persisted to the DB are never missed.
export const rangedSessions = computed<SessionSummaryCard[]>(() => {
  const range = timeRange.value
  const agent = selectedAgentFilter.value

  if (range.preset === 'all') {
    return agentFilteredSessions.value
  }

  const since = range.since ?? 0
  const until = range.until ?? Date.now()

  // Always include in-memory sessions that fall in the window (covers sessions not yet in DB)
  const allInMemory = agentFilteredSessions.value
  const inMemory = allInMemory.filter(s => {
    if (!s.startTime) return false
    const ms = new Date(s.startTime).getTime()
    return ms >= since && ms <= until
  })

  const dbResults = rangedSearchResults.value
  if (!dbResults) return inMemory  // still loading — show in-memory matches as fallback

  // Merge DB results (historical) with in-memory sessions, deduplicate by sessionId
  const dbIds = new Set(dbResults.sessions.map(s => s.sessionId))
  const merged = [
    ...dbResults.sessions,
    ...inMemory.filter(s => !dbIds.has(s.sessionId)),
  ]
  merged.sort((a, b) => Date.parse(b.startTime || '0') - Date.parse(a.startTime || '0'))

  const wsFilter = workspaceFilter.value.trim()
  const scoped = wsFilter === '' ? merged : (() => {
    const info = repoInfo.value
    return merged.filter(s => matchesRepoQuery(s.workspace ?? '', wsFilter, info))
  })()

  const lang = languageFilter.value
  const langScoped = lang === 'all' ? scoped : scoped.filter(s => matchesLanguageFilter(s, lang))
  if (agent === 'all') return langScoped
  return langScoped.filter(s => s.source === agent)
})

// Text- + initiator-filtered view of rangedSessions, ahead of the Outcome filter — this is the
// candidate set OutcomeFilterBar (App.tsx) eagerly requests git outcomes for, since it's the
// largest set the Outcome filter could ever need to narrow (before that filter itself removes
// anything). Exported so that candidate list and the actual filter step can't drift apart.
/** The text (or evidence-set) and initiator filters, as one test per trace: what narrows
 *  rangedSessions into preOutcomeFilteredSessions, and the previous-period set below the same way. */
function matchesTextAndInitiator(s: SessionSummaryCard): boolean {
  const evIds = evidenceSessionIds.value
  if (evIds !== null) {
    if (!evIds.has(s.sessionId)) return false
  } else {
    const text = sessionTextFilter.value.toLowerCase().trim()
    // Matches prompt text, or a Trace ID pasted in either form: the raw underlying id
    // (traceId, or sessionId for sources with no separate trace id) and the normalized
    // display hash shown/copied from the trace's expanded detail (formatTraceIdHash) —
    // copying either one from anywhere in the app should find the trace here.
    const conv = conversationSearchOn.value ? conversationMatches.value : null
    if (text && !(
      (s.userRequest ?? '').toLowerCase().includes(text)
      || s.sessionId.toLowerCase().includes(text)
      || (s.traceId ?? '').toLowerCase().includes(text)
      || formatTraceIdHash(s.traceId || s.sessionId).includes(text)
      || (conv !== null && conv.text === text && conv.bySession.has(s.sessionId))
    )) return false
  }
  const iFilter = initiatorFilter.value
  if (iFilter !== 'all') {
    const init = s.initiator ?? 'user'
    if (iFilter === 'agent' ? !(init === 'agent' || init === 'api') : init !== iFilter) return false
  }
  return true
}

/** The Outcome filter, as one test per trace (a trace whose outcome hasn't resolved is left out
 *  while a specific outcome is picked: it appears once its outcome loads). */
function matchesOutcome(s: SessionSummaryCard): boolean {
  const oFilter = outcomeFilter.value
  if (oFilter === 'all') return true
  const go = gitOutcomes.value[s.sessionId]
  if (go === undefined) return false
  return outcomeToFilterBucket(go?.overall ?? null) === oFilter
}

// Text- + initiator-filtered view of rangedSessions, ahead of the Outcome filter — this is the
// candidate set OutcomeFilterBar (App.tsx) eagerly requests git outcomes for, since it's the
// largest set the Outcome filter could ever need to narrow (before that filter itself removes
// anything). Exported so that candidate list and the actual filter step can't drift apart.
export const preOutcomeFilteredSessions = computed<SessionSummaryCard[]>(() =>
  rangedSessions.value.filter(matchesTextAndInitiator))

// Outcome-filtered + sorted view — used by Efficiency, Cost, Traces, Search, Insights
export const filteredSessions = computed<SessionSummaryCard[]>(() => {
  let sessions = preOutcomeFilteredSessions.value
  if (outcomeFilter.value !== 'all') sessions = sessions.filter(matchesOutcome)
  const key = sessionSortKey.value
  const dir = sessionSortDir.value
  if (key === 'start_time') return dir === 'asc' ? [...sessions].reverse() : sessions
  // Priced once per session up front, not twice per comparison.
  const costs = key === 'cost' ? new Map(sessions.map(s => [s, calcSessionCost(s).totalUsd])) : null
  return [...sessions].sort((a, b) => {
    let cmp = 0
    switch (key) {
      case 'total_tokens': cmp = (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens); break
      case 'duration_ms':  cmp = b.durationMs - a.durationMs; break
      case 'errors':       cmp = b.errors - a.errors; break
      case 'turns':        cmp = b.turns - a.turns; break
      case 'prompt':       cmp = (a.userRequest ?? '').localeCompare(b.userRequest ?? ''); break
      case 'model':        cmp = (a.model ?? '').localeCompare(b.model ?? ''); break
      case 'language':     cmp = (a.language ? 0 : 1) - (b.language ? 0 : 1) || (a.language ?? '').localeCompare(b.language ?? ''); break
      case 'lines':        cmp = ((b.linesAdded ?? 0) + (b.linesRemoved ?? 0)) - ((a.linesAdded ?? 0) + (a.linesRemoved ?? 0)); break
      case 'source':       cmp = (a.source ?? '').localeCompare(b.source ?? ''); break
      case 'workspace':    cmp = a.workspace.localeCompare(b.workspace); break
      case 'outcome':      cmp = outcomeRank(gitOutcomes.value[b.sessionId]?.overall ?? null) - outcomeRank(gitOutcomes.value[a.sessionId]?.overall ?? null); break
      case 'signals':      cmp = signalsScore(b.loopSignals) - signalsScore(a.loopSignals); break
      case 'cost': {
        const costA = costs!.get(a)!
        const costB = costs!.get(b)!
        cmp = costB - costA
        break
      }
    }
    return dir === 'asc' ? -cmp : cmp
  })
})

/**
 * The traces of the window just before the time filter's, the same length, under every other
 * filter: what Analytics' "vs the previous period" compares against. Null when the filter has no
 * lower bound (All), or when the loaded traces don't reach back over that whole window. They are
 * the newest N, so a window older than the oldest loaded trace would be undercounted, and a wrong
 * comparison is worse than none.
 */
export const previousPeriodSessions = computed<SessionSummaryCard[] | null>(() => {
  const range = timeRange.value
  if (range.preset === 'all' || range.since === undefined) return null
  // A specific set of traces (an insight's or a suggestion's evidence) has no previous period.
  if (evidenceSessionIds.value !== null) return null
  const until = range.since
  const since = until - ((range.until ?? Date.now()) - range.since)
  const loaded = sessionSummary.value?.sessions ?? []
  let oldest = Infinity
  for (const s of loaded) {
    const ms = s.startTime ? Date.parse(s.startTime) : NaN
    if (ms < oldest) oldest = ms
  }
  const lifetime = lifetimeStats.value
  const everything = lifetime !== null && loaded.length >= lifetime.totalSessions
  if (!everything && !(oldest <= since)) return null
  return agentFilteredSessions.value.filter(s => {
    const ms = s.startTime ? Date.parse(s.startTime) : NaN
    return ms >= since && ms < until && matchesTextAndInitiator(s) && matchesOutcome(s)
  })
})

export const agentPresence = computed(() => {
  const sessions = rangedSessions.value
  return {
    claude:    sessions.some(s => s.source === 'claude_code'),
    copilot:   sessions.some(s => s.source === 'copilot'),
    codex:     sessions.some(s => s.source === 'codex'),
    opencode:  sessions.some(s => s.source === 'opencode'),
    cursor:    sessions.some(s => s.source === 'cursor'),
    antigravity: sessions.some(s => s.source === 'antigravity'),
    gemini:    sessions.some(s => s.source === 'gemini'),
    cline:     sessions.some(s => s.source === 'cline'),
  }
})
