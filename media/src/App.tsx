import { signal } from '@preact/signals'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { receiveConversationMatches, startConversationSearch } from './conversationSearch'
import {
  sessionSummary, toolCalls,
  selectedAgentFilter, availableAgents, showAgentFilter, languageFilter, availableLanguages, initiatorFilter, dataSourceFilter, captureFilter, sessionLimit, activeTab,
  receiveSessionTimeline, gitOutcomes, outcomeFilter, preOutcomeFilteredSessions, requestGitOutcomesFor, gitOutcomeRequestSettled,
  runningGitCommands, deferredGitOutcomeSessionIds, actionLog,
  repoInfo,
  dailyStats, lifetimeStats, burnRateData, searchResults, rangedSearchResults, exportSearchResults,
  timeRange, makeTimeRange, makeCustomTimeRange, TIME_PRESETS, CHART_MAX, type TimePreset, type TimeRange,
  vscode, displaySessions,
  sessionTextFilter, conversationSearchOn, conversationMatches, filteredSessions, evidenceSessionIds, evidenceSessionLabel, evidenceSessionPrompt,
  sessionSortKey, sessionSortDir,
  workspaceFilter, currentWorkspace, availableWorkspaces, hasAnyWorkspace, requestRepoHash, shortWorkspaceName,
  enableOtelIngestion, enableLogIngestion, otlpPort, otelReconfigureResult, type OtelReconfigureResult,
  collectorConflict, type CollectorConflict, logIngestProgress, agentSetupPending, agentRestartNeeded,
  getSessionsPagination, applySessionDelta, type SessionDelta, goToHelp, riskSignals,
  configOpen, alertsOpen, filtersOpen, filtersFocusField, exportOpen, importOpen, importDroppedFile,
  goToAnalytics, goToAdvisor, isAnalyticsView, isAdvisorView,
} from './state'
import { useDialog } from './a11y'
import type { TimelineEntry, AgentFilter, LanguageFilter, DailyStatRow, LifetimeStats, BurnRate, Projection, SessionSummaryCard, GitOutcome, LoopSignal, VersionCheckResponse, ActionLogEntry, LogIngestProgress, AgentRestartNeeded } from './types'
import { Wordmark } from './Wordmark'
import { isHostMessage, getAgentColorVar } from './utils'
import { LANGUAGE_LABELS } from './language'
import {
  msToTimeInput, timeRangeLabel, clearTraceFilters, activeSecondaryFilters,
  OUTCOME_FILTER_OPTIONS, DATA_SOURCE_FILTER_OPTIONS, INITIATOR_FILTER_OPTIONS, CAPTURE_FILTER_OPTIONS,
} from './traceFilters'

// Tab components
import { Sessions } from './tabs/Sessions'
import { Analytics } from './tabs/Analytics'
import { computeAlertCount, checkAlerts } from './tabs/Alerts'
import { AlertsPanel, openAlertsPanel, openAlertCard } from './AlertsPanel'
import { ExportDialog } from './tabs/Export'
import { ImportDialog } from './tabs/Import'
import { Help } from './tabs/Help'
import { Pricing } from './tabs/Pricing'
import { Patterns } from './tabs/Patterns'
import { checkAutomations } from './tabs/Automation'
import { receiveInstructionMessage, receiveInstructionApplied } from './tabs/Instructions'
import { AgentsSettings } from './tabs/AgentHealth'
import { adapterHealth, type AgentHealthRow } from './agentHealth'
import { IngestionToggles, McpToggle, OtelReconfigureButton, DashboardPortSetting, CloudStorageProjectsSetting, ThemeToggle, SessionsPageSizeControl, ShowPlanLimitsToggle, PageSizeSelect, SessionsPager } from './tabs/Settings'
import { OrgButton, OrgPanel, OrgNoticeBanner, orgOpen, requestOrgStatus, handleOrgPanelMessage } from './orgPanel'
import { planUsageSnapshot, type PlanUsageSnapshot } from './planUsage'
import { suggestionUrl } from './suggest'
import { AGENT_SETUP_DECLINED, AGENT_SETUP_DONT, AGENT_SETUP_EXPLANATION, AGENT_SETUP_NOT_NOW, AGENT_SETUP_QUESTION, AGENT_SETUP_YES } from './agentSetupText'
import { IconChevron, IconClose, IconWarning } from './icons'

/** The REPO filter's empty state, shown as its placeholder and first list entry. */
const REPO_ALL = 'All'


// Standalone opens with the left activity sidebar collapsed by default, since it
// duplicates content already visible in the main dashboard. VS Code's native
// sidebar (toggled via workbench commands, not this panel) defaults to open.
const sidebarOpen = signal(window.__STANDALONE__ !== true)
const actionLogOpen = signal(false)
const versionCheckOpen = signal(false)
const versionCheck = signal<VersionCheckResponse | null>(null)

// `id` stays 'sessions' — it's an internal routing key, not shown anywhere. The
// user-facing vocabulary is "Trace" (one prompt-to-response cycle); see the
// glossary in Help.tsx.
const TABS = [
  { id: 'sessions',   label: 'Traces',     title: 'Trace list with expand-in-place detail: waterfall, files, cost, and flagged issues for each trace.' },
  { id: 'analytics',  label: 'Analytics',  title: 'What happened: cost, output, efficiency, and agents side by side.' },
  { id: 'patterns',   label: 'Advisor',    title: 'What to do: ranked recommendations, instruction files, and whether applied changes worked.' },
]

// See flushOutcomes in App's message handler.
const GIT_OUTCOME_FLUSH_MS = 50

function ActivePanel() {
  const tab = normalizeTabId(activeTab.value)
  switch (tab) {
    case 'sessions':  return <Sessions />
    case 'analytics': return <Analytics />
    case 'patterns':  return <Patterns />
    case 'help':      return <Help />
    case 'pricing':   return <Pricing />
    default:          return null
  }
}

function normalizeTabId(tab: string): string {
  return tab
}

function ConfigPanel() {
  const open = configOpen.value
  const ref = useDialog<HTMLDivElement>(open, () => { configOpen.value = false })

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
      inert={!open}
      aria-hidden={!open}
      style={`visibility:${open ? 'visible' : 'hidden'};position:fixed;top:0;right:0;bottom:0;width:min(440px,100%);background:var(--vscode-editor-background);border-left:1px solid var(--border);z-index:200;overflow-y:auto;transition:transform 0.2s ease;transform:${open ? 'translateX(0)' : 'translateX(100%)'};box-shadow:-4px 0 20px rgba(0,0,0,0.4)`}
    >
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--vscode-editor-background);z-index:1">
        <h2 id="settings-drawer-title" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin:0">Settings</h2>
        <button
          onClick={() => configOpen.value = false}
          style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:18px;padding:0 4px;line-height:1"
          title="Close (Esc)"
          aria-label="Close settings"
        ><IconClose size={14} /></button>
      </div>
      {window.__STANDALONE__ === true && <ThemeToggle />}
      <SessionsPageSizeControl />
      <ShowPlanLimitsToggle />
      <IngestionToggles />
      <OtelReconfigureButton />
      {window.__STANDALONE__ === true && <DashboardPortSetting />}
      {window.__STANDALONE__ === true && <CloudStorageProjectsSetting />}
      <McpToggle />
      <AgentsSettings />
      <ImportSetting />
    </div>
  )
}

// Settings' Data section: the way in to Import besides dropping a file on the dashboard. Export
// lives on the Traces filter row instead, since it exports what the filters select.
function ImportSetting() {
  return (
    <div style="padding:12px 16px;border-bottom:1px solid var(--border)">
      <div style="font-size:12px;font-weight:600;color:var(--fg);margin-bottom:6px">Data</div>
      <button
        class="export-btn export-btn-secondary"
        onClick={() => { configOpen.value = false; importOpen.value = true }}
      >Import traces…</button>
      <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:6px">
        Load a TraceRoost JSON export, such as one a teammate sent you. You can also drop the file anywhere on the dashboard.
      </div>
    </div>
  )
}

// A file dragged over the dashboard: show a drop target, and hand a dropped file to the Import
// drawer. Only file drags count, so dragging text or a link inside the page is left alone. The
// Import drawer's own drop zone stops its drops from reaching this.
function useFileDrop(): boolean {
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    // dragenter/dragleave fire for every child crossed, so count them instead of toggling.
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true
    const onEnter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true) } }
    const onLeave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false) } }
    const onOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault() }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (!file) return
      importDroppedFile.value = file
      importOpen.value = true
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
  return dragging
}

function relativeTime(ms: number): string {
  const deltaSec = Math.round((Date.now() - ms) / 1000)
  if (deltaSec < 5) return 'just now'
  if (deltaSec < 60) return `${deltaSec}s ago`
  const deltaMin = Math.round(deltaSec / 60)
  if (deltaMin < 60) return `${deltaMin}m ago`
  const deltaHr = Math.round(deltaMin / 60)
  return `${deltaHr}h ago`
}

function ActionLogRow({ entry }: { entry: ActionLogEntry }) {
  const running = entry.finishedAt === null
  return (
    <div style="padding:8px 12px;border-bottom:1px solid var(--border);font-size:11px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--muted)">
        <span>{relativeTime(entry.startedAt)}</span>
        {running ? <span style="color:var(--vscode-textLink-foreground, #4fc3f7)">running…</span> : entry.failed ? <span style="color:var(--vscode-errorForeground, #f44747)">failed</span> : null}
      </div>
      <div style="color:var(--fg);margin-top:2px">{entry.gloss ?? entry.raw}</div>
      <div style="color:var(--muted);font-family:var(--vscode-editor-font-family,monospace);margin-top:2px;overflow-wrap:break-word">
        {entry.cwd}: {entry.raw}
      </div>
    </div>
  )
}

// action-log.md: "what happened," not a replacement for GitCommandStatusBar's "what's happening
// right now" footer ticker — this panel is the persistent history, that ticker stays as-is.
function ActionLogPanel() {
  const open = actionLogOpen.value
  const ref = useDialog<HTMLDivElement>(open, () => { actionLogOpen.value = false })

  const entries = actionLog.value
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="action-log-title"
      inert={!open}
      aria-hidden={!open}
      style={`visibility:${open ? 'visible' : 'hidden'};position:fixed;top:0;right:0;bottom:0;width:min(440px,100%);background:var(--vscode-editor-background);border-left:1px solid var(--border);z-index:200;overflow-y:auto;transition:transform 0.2s ease;transform:${open ? 'translateX(0)' : 'translateX(100%)'};box-shadow:-4px 0 20px rgba(0,0,0,0.4)`}
    >
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--vscode-editor-background);z-index:1">
        <h2 id="action-log-title" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin:0">Action log</h2>
        <button
          onClick={() => actionLogOpen.value = false}
          style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:18px;padding:0 4px;line-height:1"
          title="Close (Esc)"
          aria-label="Close action log"
        ><IconClose size={14} /></button>
      </div>
      {entries.length === 0
        ? <div style="padding:14px;font-size:11px;color:var(--muted)">Nothing has run yet since TraceRoost started.</div>
        : [...entries].reverse().map(e => <ActionLogRow key={e.id} entry={e} />)}
    </div>
  )
}

function IconBell() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  )
}

// Panel-left: the frame with a left column that VS Code, Lucide and most editors use for "toggle
// the side panel". The column fills in while the sidebar is open, the same on/off cue VS Code's
// own layout toggles use.
function IconPanelLeft({ open }: { open: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block" aria-hidden="true">
      {open && <path d="M5 3h4v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" opacity=".45" />}
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="9" y1="3" x2="9" y2="21" />
    </svg>
  )
}

// An agent trace is "live" while its last activity is this recent. Matches the sidebar's own
// Active window (src/sidebarPanel.ts getLastActivity) so the dot on the toggle and the sidebar's
// "Active" status agree.
const LIVE_WINDOW_MS = 45_000

/** Whether an agent trace is in progress right now: the newest end time across all sessions
 *  (unfiltered, so a filter can't hide live work) is inside LIVE_WINDOW_MS. Rechecked every 5s
 *  so the dot clears on its own once the agent goes quiet. */
function useTraceLive(): boolean {
  const sessions = sessionSummary.value?.sessions
  const lastMs = useMemo(() => {
    let last = 0
    for (const s of sessions ?? []) {
      const start = Date.parse(s.startTime)
      if (Number.isFinite(start)) last = Math.max(last, start + (s.durationMs || 0))
    }
    return last
  }, [sessions])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(id)
  }, [])
  // A newer delta re-renders with a fresh lastMs; take the later of the two clocks so a trace
  // that just arrived counts as live without waiting for the next tick.
  const at = Math.max(now, Date.now())
  return lastMs > 0 && at - lastMs < LIVE_WINDOW_MS
}

function SidebarToggleButton() {
  const open = sidebarOpen.value
  const live = useTraceLive()
  const label = open ? 'Hide live trace activity' : 'Show live trace activity'
  return (
    <button
      class={'sidebar-toggle-btn' + (open ? ' open' : '')}
      title={live ? `${label} (an agent is working now)` : label}
      aria-label={label}
      aria-pressed={open}
      onClick={() => {
        const opening = !sidebarOpen.value
        sidebarOpen.value = opening
        if (vscode) {
          vscode.postMessage({ type: opening ? 'openSidebar' : 'closeSidebar' })
        } else {
          window.dispatchEvent(new CustomEvent('traceroost:sidebar', { detail: { open: opening } }))
        }
      }}
    >
      <IconPanelLeft open={open} />
      {live && <span class="live-dot" aria-hidden="true" />}
    </button>
  )
}

function IconGear() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

// Fixed 12x12 so a status icon appearing/disappearing next to it never reflows neighboring
// controls — used beside the Filters button while git outcomes are still resolving.
function IconSpinner() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" style="display:block;animation:tr-spin 0.8s linear infinite">
      <path d="M21 12a9 9 0 1 1-9-9" />
    </svg>
  )
}

function IconHelp() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <line x1="12" y1="17" x2="12.01" y2="17" stroke-width="3" />
    </svg>
  )
}

function IconLog() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <path d="M8 6h13M8 12h13M8 18h13" />
      <path d="M3 6h.01M3 12h.01M3 18h.01" />
    </svg>
  )
}

// A person shouting — head and shoulders with sound waves from the mouth. Same path data as
// TraceRoost Cloud's public/brand/suggest.svg, at the header icons' stroke width.
function IconSuggest() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <circle cx="8" cy="8" r="3.5" />
      <path d="M2 21v-1.5A5.5 5.5 0 0 1 7.5 14h1a5.5 5.5 0 0 1 5.5 5.5V21" />
      <path d="M14.5 6a3.5 3.5 0 0 1 0 5" />
      <path d="M17.5 4a6.5 6.5 0 0 1 0 9" />
      <path d="M20.5 2a9.5 9.5 0 0 1 0 13" />
    </svg>
  )
}

function IconDollar() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <circle cx="12" cy="12" r="10" />
      <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
      <path d="M12 6v12" />
    </svg>
  )
}

function IconUpdate() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  )
}

function BellButton() {
  void displaySessions.value
  const count = computeAlertCount()
  const open = alertsOpen.value
  // Opens the Alerts panel (AlertsPanel.tsx) on its Active tab: what's firing now, with the
  // alert and automation settings one tab over.
  return (
    <div style="position:relative;display:flex;align-items:center">
      <button
        class={'icon-btn' + (open ? ' active' : '')}
        title={count > 0 ? `Alerts: ${count} triggered` : 'Alerts'}
        aria-label={count > 0 ? `Alerts (${count})` : 'Alerts'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { if (open) alertsOpen.value = false; else openAlertsPanel('active') }}
      ><IconBell /></button>
      {count > 0 && <span class="alert-badge">{count}</span>}
    </div>
  )
}

function UpdateStatusCard({ info }: { info: VersionCheckResponse }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') versionCheckOpen.value = false }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <div style="position:fixed;inset:0;z-index:199" onClick={() => versionCheckOpen.value = false} />
      <div style="position:fixed;top:35px;right:8px;width:min(400px,calc(100vw - 16px));background:var(--vscode-editor-background);border:1px solid var(--border);border-radius:6px;box-shadow:0 4px 20px rgba(0,0,0,0.5);z-index:200;overflow:hidden">
        <div style="padding:8px 12px;border-bottom:1px solid var(--border);font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.4px;color:var(--muted)">
          Update Available
        </div>
        <div style="padding:12px;font-size:12px;color:var(--fg);line-height:1.5">
          <div style="margin-bottom:8px">
            Running <strong>v{info.currentVersion}</strong>; <strong>v{info.latestVersion}</strong> is available{info.isDesktop ? '' : ' on npm'}.
          </div>
          {info.isDesktop && info.recommendedUrl ? (
            <div style="margin-bottom:6px">
              <a href={info.recommendedUrl} target="_blank" rel="noreferrer">Download the new desktop app from GitHub Releases</a>
              <div style="font-size:11px;color:var(--muted);margin-top:4px">Install it over this one; your traces and settings are kept.</div>
            </div>
          ) : (
            <>
              <div style="margin-bottom:8px;color:var(--muted)">
                {info.isService
                  ? 'Update the background service:'
                  : info.isDocker
                    ? 'Pull the new image:'
                    : "TraceRoost isn't running as a background service, the recommended way to run it so incoming OTel data is never lost. Install it (this also updates you to the latest version):"}
              </div>
              <code style="display:block;padding:6px 8px;background:var(--hover);border-radius:3px;font-size:11px;margin-bottom:6px;user-select:all">{info.recommendedCommand}</code>
            </>
          )}
          {info.isDocker && (
            <div style="font-size:11px;color:var(--muted)">
              Then stop and remove this container and start a new one with your usual <code>docker run</code> command (with <code>--pull=always</code>, that run alone also fetches the new image). Mount a volume on <code>/data</code> to keep your traces and access token across containers.
            </div>
          )}
          {!info.isService && !info.isDocker && !info.isDesktop && (
            <div style="font-size:11px;color:var(--muted)">
              Or for a quick one-off look: <code>npx traceroost@latest</code> · Homebrew: <code>brew upgrade traceroost</code> · Docker: <code>docker pull traceroost/traceroost</code> and re-run your <code>docker run</code> command.
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function UpdateButton() {
  const info = versionCheck.value
  if (!info || !info.updateAvailable) { return null }
  const open = versionCheckOpen.value
  return (
    <div style="position:relative;display:flex;align-items:center">
      <button
        class={'icon-btn' + (open ? ' active' : '')}
        title={`Update available: v${info.latestVersion}`}
        aria-label={`Update available: v${info.latestVersion}`}
        aria-expanded={open}
        onClick={() => { versionCheckOpen.value = !versionCheckOpen.value }}
      ><IconUpdate /></button>
      <span class="alert-badge">!</span>
      {open && <UpdateStatusCard info={info} />}
    </div>
  )
}

function GearButton() {
  const active = configOpen.value
  return (
    <button
      class={'icon-btn' + (active ? ' active' : '')}
      title="Settings"
      aria-label="Settings"
      aria-expanded={active}
      onClick={() => { configOpen.value = !configOpen.value }}
    ><IconGear /></button>
  )
}

function HelpButton() {
  const isActive = normalizeTabId(activeTab.value) === 'help'
  return (
    <button
      class={'icon-btn' + (isActive ? ' active' : '')}
      title="Help"
      aria-label="Help"
      aria-pressed={isActive}
      onClick={() => { activeTab.value = 'help' }}
    ><IconHelp /></button>
  )
}

function LogButton() {
  const active = actionLogOpen.value
  return (
    <button
      class={'icon-btn' + (active ? ' active' : '')}
      title="Action log: every command TraceRoost has run on your machine"
      aria-label="Action log"
      aria-expanded={active}
      onClick={() => { actionLogOpen.value = !actionLogOpen.value }}
    ><IconLog /></button>
  )
}

function PricingButton() {
  const isActive = normalizeTabId(activeTab.value) === 'pricing'
  return (
    <button
      class={'icon-btn' + (isActive ? ' active' : '')}
      title="Pricing"
      aria-label="Pricing"
      aria-pressed={isActive}
      onClick={() => { activeTab.value = 'pricing' }}
    ><IconDollar /></button>
  )
}

// A link, not a message to the host: like Help's external links, VS Code opens an https link
// clicked in a webview with env.openExternal, and the standalone dashboard opens a new tab.
// See suggest.ts for what the URL may carry.
function SuggestButton() {
  const tab = normalizeTabId(activeTab.value)
  const tabLabel = TABS.find(t => t.id === tab)?.label ?? (tab === 'help' ? 'Help' : tab === 'pricing' ? 'Pricing' : tab)
  return (
    <a
      class="icon-btn"
      href={suggestionUrl(window.__VERSION__, tabLabel)}
      target="_blank"
      rel="noreferrer"
      title="Make a suggestion (opens TraceRoost's suggestion page in your browser)"
      aria-label="Make a suggestion"
    ><IconSuggest /></a>
  )
}

export function App() {
  useEffect(() => { startConversationSearch() }, [])
  // Global smart tooltip for [data-tip] elements, and a fast replacement for the browser's own
  // [title] tooltip — native title tooltips take ~1s+ (OS/browser-controlled, not something CSS
  // or JS can shorten) to appear, which reads as sluggish given how many small badges/pills
  // throughout this app rely on title text to explain themselves. This shows the same styled
  // tooltip for either attribute after one short, consistent delay — on hover, and on keyboard
  // focus so tooltip-only meaning is reachable without a mouse. The native title is temporarily
  // removed while hovered/focused (restored on mouseout/focusout) so it can't also pop in later,
  // stacked on top of this one.
  useEffect(() => {
    const HOVER_DELAY_MS = 150
    let tipEl: HTMLDivElement | null = null
    let showTimer: ReturnType<typeof setTimeout> | null = null
    let activeTarget: HTMLElement | null = null
    // The target whose tooltip Escape dismissed: it stays dismissed while the pointer or focus is
    // still on it (moving over its children fires mouseover again), and shows again once left.
    let dismissedTarget: HTMLElement | null = null

    function clearTimer() {
      if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
    }

    function positionAndShow(target: HTMLElement, text: string) {
      if (!tipEl) {
        tipEl = document.createElement('div')
        tipEl.className = 'metric-tooltip'
        document.body.appendChild(tipEl)
      }
      // data-tip-html opts a target into a handful of hand-written <b> headings (e.g. the Signals
      // column's formula/action text) — every other [title]/[data-tip] in the app keeps the
      // textContent default so nothing else can have HTML text accidentally rendered as markup.
      if (target.hasAttribute('data-tip-html')) {
        tipEl.innerHTML = text
      } else {
        tipEl.textContent = text
      }
      tipEl.style.display = 'block'
      const rect = target.getBoundingClientRect()
      const tipW = 220, tipH = tipEl.offsetHeight || 60
      let left = rect.left + rect.width / 2 - tipW / 2
      let top = rect.bottom + 6
      // Keep within viewport horizontally
      if (left < 4) left = 4
      if (left + tipW > window.innerWidth - 4) left = window.innerWidth - tipW - 4
      // If overflowing bottom, show above
      if (top + tipH > window.innerHeight - 4) top = rect.top - tipH - 6
      tipEl.style.left = left + 'px'
      tipEl.style.top = top + 'px'
    }

    function restoreNativeTitle(target: HTMLElement) {
      const native = target.getAttribute('data-native-title')
      if (native !== null) {
        target.setAttribute('title', native)
        target.removeAttribute('data-native-title')
      }
    }

    function show(e: MouseEvent | FocusEvent) {
      const el = e.target as HTMLElement | null
      if (!el?.closest) return
      // Keyboard focus shows the same tooltip as hover. Focus from a mouse click doesn't — the
      // pointer is already hovering it, and a click-focused button shouldn't re-trigger it.
      if (e.type === 'focusin' && !el.matches(':focus-visible')) return
      const target = el.closest('[data-tip], [title]') as HTMLElement | null
      if (!target || target === activeTarget || target === dismissedTarget) return
      clearTimer()
      activeTarget = target
      // Suppress the native tooltip right away (not after the delay) so it never gets a chance
      // to start its own much-longer timer in parallel.
      const nativeTitle = target.getAttribute('title')
      if (nativeTitle !== null) {
        target.setAttribute('data-native-title', nativeTitle)
        target.removeAttribute('title')
      }
      showTimer = setTimeout(() => {
        const text = target.getAttribute('data-tip') ?? target.getAttribute('data-native-title')
        if (text) positionAndShow(target, text)
      }, HOVER_DELAY_MS)
    }

    function hide(e: MouseEvent | FocusEvent) {
      const el = e.target as HTMLElement | null
      if (!el?.closest) return
      const related = e.relatedTarget as Node | null
      if (dismissedTarget?.contains(el) && !(related && dismissedTarget.contains(related))) dismissedTarget = null
      const target = el.closest('[data-tip], [data-native-title]') as HTMLElement | null
      if (!target) return
      // Moving onto a child of the same target (e.g. an icon inside a titled pill) isn't a real
      // leave — mouseout/mouseover delegation fires for that boundary too, and without this
      // check the tooltip would flicker hidden-then-rescheduled on every such internal move.
      if (related && target.contains(related)) return
      restoreNativeTitle(target)
      clearTimer()
      activeTarget = null
      if (tipEl) tipEl.style.display = 'none'
    }

    // Escape dismisses a showing tooltip without moving focus or the pointer (WCAG 1.4.13).
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !activeTarget) return
      restoreNativeTitle(activeTarget)
      clearTimer()
      // Forget it as the active target, or show() would ignore it for good and its styled
      // tooltip would never appear again.
      dismissedTarget = activeTarget
      activeTarget = null
      if (tipEl) tipEl.style.display = 'none'
    }

    document.addEventListener('mouseover', show)
    document.addEventListener('mouseout', hide)
    document.addEventListener('focusin', show)
    document.addEventListener('focusout', hide)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mouseover', show)
      document.removeEventListener('mouseout', hide)
      document.removeEventListener('focusin', show)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('keydown', onKey)
      clearTimer()
      if (tipEl) { tipEl.remove(); tipEl = null }
    }
  }, [])

  // Handle messages from the extension host
  useEffect(() => {
    let initialLoadDone = false
    // Revision of the host-side state this webview holds (webviewSessionSync.ts). Undefined under
    // the standalone server, which never sends one and always posts sessions in full.
    let sessionRev = window.__INITIAL_SESSION_REV__
    let resyncPending = false
    const requestResync = () => {
      if (resyncPending) return
      resyncPending = true
      vscode?.postMessage({ type: 'requestFullUpdate' })
    }
    // Git outcomes arrive one message per session — thousands, a couple of ms apart, on a cold
    // start — and copying the whole map for each one was quadratic (a 20k-session history pinned
    // the webview's main thread for the whole warm-up). Replies are applied in one copy per
    // GIT_OUTCOME_FLUSH_MS window instead; any other message flushes them first, so ordering
    // against gitOutcomeDeferred/update is unchanged.
    let pendingOutcomes: Record<string, GitOutcome | null> | null = null
    const settledOutcomeIds = new Set<string>()
    const flushOutcomes = () => {
      const pending = pendingOutcomes
      if (!pending) return
      pendingOutcomes = null
      gitOutcomes.value = { ...gitOutcomes.value, ...pending }
      for (const id of settledOutcomeIds) {
        gitOutcomeRequestSettled(id)
        if (deferredGitOutcomeSessionIds.has(id)) deferredGitOutcomeSessionIds.delete(id)
      }
      settledOutcomeIds.clear()
    }
    const handler = (e: MessageEvent) => {
      if (!isHostMessage(e) || e.data === null || typeof e.data !== 'object') return
      const incomingType = (e.data as { type?: unknown } | null)?.type
      if (pendingOutcomes && incomingType !== 'gitOutcome' && incomingType !== 'gitOutcomeCache'
        && incomingType !== 'gitOutcomeCacheBatch') flushOutcomes()
      const msg = e.data as {
        type: string
        summary?: { toolCalls?: Record<string, number> }
        sessionSummary?: typeof sessionSummary.value
        sessionDelta?: SessionDelta
        base?: number
        rev?: number
        tab?: string
        anchor?: string
        agentFilter?: AgentFilter
        sessionLimit?: number
        workspaceFilter?: string
        textFilter?: string
        sessionId?: string
        timeline?: TimelineEntry[]
        outcome?: GitOutcome | null
        riskSignals?: LoopSignal[]
        outcomes?: Record<string, GitOutcome>
        workspace?: string
        name?: string | null
        hash?: string | null
        githubUrl?: string | null
        spanId?: string
        field?: string
        content?: string | null
        analyticsData?: { dailyStats: DailyStatRow[]; lifetimeStats: LifetimeStats }
        burnRate?: { sessionId: string; burnRate: BurnRate; projection: Projection | null } | null
        sessions?: SessionSummaryCard[]
        totalCount?: number
        offset?: number
        enableOtelIngestion?: boolean
        enableLogIngestion?: boolean
        otlpPort?: number
        collectorConflict?: CollectorConflict
        agentSetupPending?: boolean
        agentRestart?: AgentRestartNeeded
        logIngest?: LogIngestProgress
        currentWorkspace?: string | null
        results?: OtelReconfigureResult
        commands?: string[]
        entries?: ActionLogEntry[]
        snapshot?: PlanUsageSnapshot
        rows?: AgentHealthRow[]
      }
      // Org panel (TraceRoost Cloud) messages — see orgPanel.ts; the core edition's stub handles none.
      if (handleOrgPanelMessage(msg)) return
      // Its own message type rather than a field on 'update': it's sent many times a second during
      // a startup log load, and every 'update' also re-runs alert and automation checks.
      if (msg.type === 'logIngest') { logIngestProgress.value = msg.logIngest ?? null; return }
      if (msg.type === 'update') {
        if (msg.enableOtelIngestion !== undefined) enableOtelIngestion.value = msg.enableOtelIngestion
        if (msg.enableLogIngestion !== undefined) enableLogIngestion.value = msg.enableLogIngestion
        if (msg.otlpPort !== undefined) otlpPort.value = msg.otlpPort
        if (msg.collectorConflict !== undefined) collectorConflict.value = msg.collectorConflict
        if (msg.agentSetupPending !== undefined) agentSetupPending.value = msg.agentSetupPending
        if (msg.agentRestart !== undefined) agentRestartNeeded.value = msg.agentRestart
        if (msg.currentWorkspace !== undefined) currentWorkspace.value = msg.currentWorkspace
        if (msg.summary?.toolCalls) toolCalls.value = msg.summary.toolCalls
        if (msg.sessionSummary !== undefined) {
          sessionSummary.value = msg.sessionSummary
          sessionRev = msg.rev
          resyncPending = false
        } else if (msg.base !== undefined && (resyncPending || msg.base !== sessionRev)) {
          requestResync()
        } else if (msg.sessionDelta) {
          const next = applySessionDelta(sessionSummary.peek(), msg.sessionDelta)
          if (next) {
            sessionSummary.value = next
            sessionRev = msg.rev
          } else {
            requestResync()
          }
        } else if (msg.rev !== undefined) {
          sessionRev = msg.rev
        }
        // Warm the git-outcome cache in the background as soon as sessions load, rather than
        // waiting for the Outcome filter to be engaged (useOutcomeResolution below) or the Outcome
        // column to scroll into view (Sessions.tsx). Both of those still fire their own request
        // on top of this — requestGitOutcomesFor already skips anything already resolved or
        // in flight, so that's a cheap no-op once this has run. This is what makes turning the
        // Outcome filter on feel instant on a repeat visit instead of kicking off a fresh batch
        // of git subprocesses right when the user asks to see results. Re-run on every update,
        // unchanged sessions included — it's also what re-asks for sessions the host deferred.
        if (msg.sessionSummary !== null && (msg.sessionSummary !== undefined || msg.rev !== undefined)) {
          const current = sessionSummary.peek()
          if (current) requestGitOutcomesFor(current.sessions)
        }
        if (msg.analyticsData) {
          dailyStats.value = msg.analyticsData.dailyStats
          lifetimeStats.value = msg.analyticsData.lifetimeStats
        }
        if (msg.burnRate !== undefined) {
          burnRateData.value = msg.burnRate ?? null
        }
        if (!initialLoadDone) {
          initialLoadDone = true
          setTimeout(() => {
            checkAutomations(sessionSummary.value?.sessions ?? displaySessions.value)
            checkAlerts()
          }, 0)
        } else {
          setTimeout(() => {
            const triggers = checkAutomations(displaySessions.value)
            for (const t of triggers) {
              vscode?.postMessage({ type: 'automation', ...t })
            }
            const alertNotifications = checkAlerts()
            for (const a of alertNotifications) {
              vscode?.postMessage({ type: 'alert', alertId: a.alertId, label: a.label, detail: a.detail, severity: a.severity, sessionId: a.sessionId })
            }
          }, 0)
        }
      } else if (msg.type === 'sessionDetail' && msg.sessionId) {
        receiveSessionTimeline(msg.sessionId, msg.timeline ?? [])
      } else if (msg.type === 'gitOutcomeCache' && msg.sessionId) {
        if (!pendingOutcomes) {
          pendingOutcomes = {}
          setTimeout(flushOutcomes, GIT_OUTCOME_FLUSH_MS)
        }
        pendingOutcomes[msg.sessionId] = msg.outcome ?? null
      } else if (msg.type === 'gitOutcomeCacheBatch' && msg.outcomes) {
        if (!pendingOutcomes) {
          pendingOutcomes = {}
          setTimeout(flushOutcomes, GIT_OUTCOME_FLUSH_MS)
        }
        const current = gitOutcomes.peek()
        for (const [id, outcome] of Object.entries(msg.outcomes)) {
          if (current[id] === undefined && pendingOutcomes[id] === undefined) pendingOutcomes[id] = outcome
        }
      } else if (msg.type === 'gitOutcome' && msg.sessionId) {
        if (!pendingOutcomes) {
          pendingOutcomes = {}
          setTimeout(flushOutcomes, GIT_OUTCOME_FLUSH_MS)
        }
        pendingOutcomes[msg.sessionId] = msg.outcome ?? null
        settledOutcomeIds.add(msg.sessionId)
        // Only an array is an answer: the host leaves the field off when it had no timeline to
        // check (a stored VS Code trace), which mustn't erase what an earlier reply found.
        if (Array.isArray(msg.riskSignals)) {
          const prev = riskSignals.value[msg.sessionId]
          if (msg.riskSignals.length > 0 || (prev && prev.length > 0)) {
            riskSignals.value = { ...riskSignals.value, [msg.sessionId]: msg.riskSignals }
          }
        }
      } else if (msg.type === 'gitOutcomeDeferred' && msg.sessionId) {
        // Session is still inside its active-session grace window — no git classification ran or
        // will run for it yet, so it shouldn't count toward the Outcome filter's "resolving N
        // outcomes" spinner (see deferredGitOutcomeSessionIds in state.ts). A provisional stored
        // value, if present, stays visible until the grace revisit supplies the fresh result.
        gitOutcomeRequestSettled(msg.sessionId)
        deferredGitOutcomeSessionIds.add(msg.sessionId)
      } else if (msg.type === 'runningGitCommands' && Array.isArray(msg.commands)) {
        runningGitCommands.value = msg.commands
      } else if (msg.type === 'actionLog' && Array.isArray(msg.entries)) {
        actionLog.value = msg.entries
      } else if (msg.type === 'adapterHealth' && Array.isArray(msg.rows)) {
        adapterHealth.value = msg.rows
      } else if (msg.type === 'planUsage' && msg.snapshot) {
        const first = planUsageSnapshot.peek() === null
        planUsageSnapshot.value = msg.snapshot
        // Plan-limit alerts read this snapshot, which arrives on its own message. The first one
        // only primes checkAlerts' fired set, the same as the initial update does.
        setTimeout(() => {
          const alertNotifications = checkAlerts()
          if (first) return
          for (const a of alertNotifications) {
            vscode?.postMessage({ type: 'alert', alertId: a.alertId, label: a.label, detail: a.detail, severity: a.severity, sessionId: a.sessionId })
          }
        }, 0)
      } else if (msg.type === 'repoHash' && msg.workspace !== undefined) {
        const entry = msg.name ? { name: msg.name, hash: msg.hash ?? null, githubUrl: msg.githubUrl ?? null } : null
        repoInfo.value = { ...repoInfo.value, [msg.workspace]: entry }
      } else if (msg.type === 'switchTab' && msg.tab) {
        const tab = normalizeTabId(msg.tab)
        if (tab === 'alerts') {
          if (typeof msg.anchor === 'string') openAlertCard(msg.anchor)
          else openAlertsPanel('active')
        } else if (tab === 'automation' || tab === 'settings-automation') {
          // Correction prompts live on their alert's card in Configure now.
          openAlertCard('context_window')
        } else if (tab === 'help' && typeof msg.anchor === 'string') {
          goToHelp(msg.anchor)
        } else if (tab === 'export') {
          // Export works on the filtered traces, so show them behind the drawer.
          activeTab.value = 'sessions'
          exportOpen.value = true
        } else if (tab === 'import') {
          importOpen.value = true
        } else if (tab === 'analytics' && isAnalyticsView(msg.anchor)) {
          goToAnalytics(msg.anchor)
        } else if (tab === 'patterns' && isAdvisorView(msg.anchor)) {
          goToAdvisor(msg.anchor)
        } else {
          activeTab.value = tab
        }
      } else if (msg.type === 'setFilter') {
        if (msg.agentFilter !== undefined) {
          selectedAgentFilter.value = msg.agentFilter
          const sel = document.getElementById('agent-filter') as HTMLSelectElement
          if (sel) sel.value = msg.agentFilter
        }
        if (msg.sessionLimit !== undefined) {
          const limit = Number(msg.sessionLimit)
          sessionLimit.value = limit
          const sel = document.getElementById('session-limit') as HTMLSelectElement
          if (sel) sel.value = String(limit)
        }
        if (msg.workspaceFilter !== undefined) {
          workspaceFilter.value = msg.workspaceFilter
        }
        if (msg.textFilter !== undefined) {
          sessionTextFilter.value = msg.textFilter
        }
      } else if (msg.type === 'conversationMatches') {
        receiveConversationMatches(msg as { text?: unknown; matches?: unknown })
      } else if (msg.type === 'instructionFiles' || msg.type === 'appliedSuggestions' || msg.type === 'dismissedSuggestions') {
        // Each reply names the workspace it answers for; stored per workspace (see Instructions.tsx).
        receiveInstructionMessage(msg as unknown as Record<string, unknown>)
      } else if (msg.type === 'reconfigureOtelResult' && msg.results) {
        otelReconfigureResult.value = msg.results
      } else if (msg.type === 'instructionApplied') {
        // The applied list itself comes in the appliedSuggestions message; this one says how long
        // an exact undo is on offer (Instructions.tsx recentApplies).
        receiveInstructionApplied(msg as unknown as Record<string, unknown>)
      } else if (msg.type === 'searchResults' && msg.sessions !== null && msg.sessions !== undefined) {
        const data = {
          sessions: msg.sessions,
          totalCount: msg.totalCount ?? 0,
          offset: msg.offset ?? 0,
        }
        const context = (msg as { context?: string }).context
        if (context === 'timeRange') {
          rangedSearchResults.value = data
        } else if (context === 'export') {
          exportSearchResults.value = data
        } else {
          searchResults.value = data
        }
      }
    }
    window.addEventListener('message', handler)
    // Standalone only: the page holds the server's first frames until the dashboard listens (see
    // standalone/server.ts's _deliver) — release them now.
    ;(window as unknown as { __trDashboardListening?: () => void }).__trDashboardListening?.()
    return () => window.removeEventListener('message', handler)
  }, [])

  // Ask once, on mount, so the tab-bar state dot is honest immediately. This is answered from
  // local data only — an unlinked install makes no request as a result of this.
  useEffect(() => { requestOrgStatus() }, [])
  void orgOpen.value

  // Standalone only — VS Code updates through the Marketplace, never npm. The server already
  // refreshes its own npm-registry check on a long interval, so one fetch per page load is
  // enough; a page reload (which `service update`/`restart` naturally causes) is enough cadence.
  useEffect(() => {
    if (window.__STANDALONE__ !== true) { return }
    fetch('/api/version-check')
      .then(res => res.ok ? res.json() : null)
      .then((data: VersionCheckResponse | null) => { if (data) { versionCheck.value = data } })
      .catch(() => { /* no update banner if the check fails — not worth surfacing an error for */ })
  }, [])

  const tab = normalizeTabId(activeTab.value)
  const showFilterBars = tab !== 'help' && tab !== 'pricing'
  const draggingFile = useFileDrop()

  return (
    <>
      <div class="tabs">
        <span class="tr-wordmark">
          <Wordmark size={15} />
        </span>
        <SidebarToggleButton />
        {/* Only the tab buttons scroll on a narrow panel; the icon cluster after them never
            shrinks, so Settings, Help and the Alerts bell stay reachable at any width. */}
        <div class="tabs-scroll">
          {TABS.map(t => <Tab key={t.id} id={t.id} label={t.label} />)}
        </div>
        <div class="tabs-icons">
          <OrgButton />
          {window.__STANDALONE__ === true && <UpdateButton />}
          <BellButton />
          <LogButton />
          <GearButton />
          <PricingButton />
          <SuggestButton />
          <HelpButton />
        </div>
      </div>

      <CollectorConflictBanner />
      <AgentSetupBanner />
      <AgentRestartBanner />
      <OrgNoticeBanner />
      <LogIngestBanner />
      {showFilterBars && <TimeRangePicker />}
      {showFilterBars && <SearchFilterBar />}
      {showFilterBars && <FilterActionsBar />}
      <div class="panel active h-scroll-hint">
        <ActivePanel />
        {tab === 'sessions' && <GitCommandStatusBar />}
      </div>

      <ConfigPanel />
      <AlertsPanel />
      <ActionLogPanel />
      <OrgPanel />
      <ExportDialog />
      <ImportDialog />
      {draggingFile && !importOpen.value && (
        <div class="file-drop-overlay" aria-hidden="true">
          <span>Drop a TraceRoost JSON export to import it</span>
        </div>
      )}
    </>
  )
}

// Footer, visible only while the host has `git` subprocesses in flight (see gitOutcome.ts's
// onRunningGitCommandsChanged) — gives the Outcome filter's "resolving N outcomes" spinner a
// concrete, live detail instead of just spinning with no indication of progress or of a slow/
// stuck classification. Always shows the most recently started command so the line reads as
// "still moving" rather than replaying the whole in-flight set.
//
// Only mounted on the Traces (Sessions) tab — its caller below gates it on `tab === 'sessions'` —
// since that's the one place the per-row git outcome badges actually resolve; showing raw git
// command lines while looking at Analytics or Advisor would be confusing/irrelevant even though
// classification can still be running in the background.
//
// Rendered as the last child inside `.panel.active` (not as a flex sibling after it) with
// `position:sticky;bottom:0`, so it sits immediately below the tab's own content — right under
// the version/paging row — rather than drifting down to the panel's full flex-filled height
// whenever content is shorter than the viewport. Sticky still keeps it pinned to the visible
// bottom edge while scrolling through long content.

// The marketplace id the extension is published under (vsce-identity.json) — used when the host
// can't say which id is installed (the background/npx service).
const PUBLISHED_EXTENSION_ID = 'agentlens.agentlens-dashboard'

// Shown on both hosts this ships as — the VS Code extension (owner 'standalone'/'foreign') and
// the background/npx service (owner 'plugin'/'foreign', which fell back to boundPort instead of
// failing to start; see standalone/server.ts's startOtlpServer). Dismissible per conflict identity
// (see dismissedKey below) — it reappears if a *different* conflict shows up (e.g. the other host
// stops and something else grabs the port), rather than staying dismissed forever once read.
function CollectorConflictBanner() {
  const conflict = collectorConflict.value
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  if (!conflict) return null
  const { owner, port, boundPort } = conflict
  const extensionId = conflict.extensionId ?? PUBLISHED_EXTENSION_ID
  const key = `${owner}:${port}:${boundPort ?? ''}`
  if (dismissedKey === key) return null
  return (
    <div class="collector-conflict-banner" role="alert">
      <span class="collector-conflict-banner-icon" aria-hidden="true"><IconWarning size={14} /></span>
      <div style="flex:1">
        {owner === 'standalone' ? (
          <>
            <strong>Not receiving OTel</strong>: the background service already holds port <code>{port}</code>.
            <ul style="margin:2px 0 0;padding-left:16px">
              <li>New traces here come from log files only (no prompt/tool content).</li>
              <li>Run TraceRoost one way per machine: background service, VS Code extension, or Docker. Recommended: the background service, which starts at login and keeps capturing OTel even when VS Code is closed, so nothing gets missed. Install with <code>npx traceroost@latest service install</code> (macOS/Linux/Windows all use the same command), or with Homebrew: <code>brew install traceroost/tap/traceroost</code> then <code>traceroost service install</code>.</li>
              <li>The service already holds this port, so: keep it and uninstall this extension (<code>code --uninstall-extension {extensionId}</code>), then reload. Or, to use VS Code instead, stop the service with <code>traceroost service stop</code>.</li>
            </ul>
          </>
        ) : owner === 'plugin' ? (
          <>
            <strong>Two TraceRoost hosts are running</strong>: the VS Code extension already holds port <code>{port}</code>; this service moved to port <code>{boundPort}</code> instead.
            <ul style="margin:2px 0 0;padding-left:16px">
              <li>{conflict.agentsRepointed === false
                ? <>Agents set up for port <code>{port}</code> still send there, so their live traces go to the extension, not here. To collect them here, use <strong>Set up agents</strong> in Settings, which points them at <code>{boundPort}</code>.</>
                : <>Agents are already pointed at <code>{boundPort}</code>, so nothing's being missed, but with both running, whichever one you close first silently stops collecting.</>}</li>
              <li>Recommended: keep this background service (it works even when VS Code is closed) and uninstall the extension (<code>code --uninstall-extension {extensionId}</code>), then reload.</li>
              <li>Prefer VS Code instead? Stop this service with <code>traceroost service stop</code>.</li>
            </ul>
          </>
        ) : boundPort !== undefined ? (
          <>
            <strong>Not receiving OTel on the default port</strong>: port <code>{port}</code> is in use by another (non-TraceRoost) application, so this service moved to port <code>{boundPort}</code> instead. {conflict.agentsRepointed === false
              ? <>Agents set up for port <code>{port}</code> still send there, so their live traces go to that application, not here. Use <strong>Set up agents</strong> in Settings to point them at <code>{boundPort}</code>.</>
              : <>Agents are already pointed at <code>{boundPort}</code>, so nothing's being missed.</>}
          </>
        ) : (
          <>
            <strong>Not receiving OTel.</strong> Port <code>{port}</code> is in use by another application, not
            TraceRoost. Change the <em>traceRoost.otlpPort</em> setting to a free port and reload this window.
          </>
        )}
      </div>
      <button
        aria-label="Dismiss"
        onClick={() => setDismissedKey(key)}
        style="background:none;border:none;color:inherit;opacity:0.7;cursor:pointer;font-size:13px;line-height:1;padding:1px 2px;flex-shrink:0"
      ><IconClose size={12} /></button>
    </div>
  )
}

// A command to copy, with a Copy button that confirms for a moment.
function CopyableCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <>
      <code>{command}</code>{' '}
      <button
        class="btn-secondary agent-restart-copy"
        aria-label={`Copy ${command}`}
        onClick={() => {
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1200)
          })
        }}
      >{copied ? 'Copied' : 'Copy'}</button>
    </>
  )
}

// After agent setup changes an agent's settings (the first setup, or the OTLP port moving), a
// session of it that was already running keeps the old settings until it is restarted, so its
// traces don't arrive. The host tracks which agents that applies to (src/agentRestart.ts) and
// drops each one when it hears from it; this lists the rest with the quickest way to restart each.
// Only the VS Code extension can do a restart itself (reloading the window, for Copilot); a
// terminal agent has to be quit and started again by the user. Dismissing tells the host, so the
// banner stays gone in every tab and after a reload, until a later setup changes settings again.
function AgentRestartBanner() {
  const needed = agentRestartNeeded.value
  if (!needed || needed.agents.length === 0) return null
  const inVsCode = window.__STANDALONE__ !== true
  const dismiss = () => {
    agentRestartNeeded.value = null
    if (inVsCode) vscode?.postMessage({ type: 'dismissAgentRestart' })
    else void fetch('/action', { method: 'POST', body: JSON.stringify({ type: 'dismissAgentRestart' }), headers: { 'Content-Type': 'application/json' } }).catch(() => { /* hidden here either way */ })
  }
  return (
    <div class="agent-setup-banner agent-restart-banner" role="status">
      <div style="flex:1">
        <strong>Restart your agents to start tracing.</strong> TraceRoost updated their settings to send to port <code>{needed.port}</code>. Sessions that were already running keep the old settings until restarted.
        <ul style="margin:2px 0 0;padding-left:16px">
          {needed.agents.includes('claudeCode') && (
            <li><strong>Claude Code</strong>: quit it in your terminal, then pick up where you left off with <CopyableCommand command="claude --continue" /></li>
          )}
          {needed.agents.includes('codex') && (
            <li><strong>Codex</strong>: quit it in your terminal, then pick up where you left off with <CopyableCommand command="codex resume --last" /></li>
          )}
          {needed.agents.includes('copilot') && (
            <li><strong>Copilot</strong>: {inVsCode
              ? <>reload this window. <button class="btn-secondary agent-restart-copy" onClick={() => vscode?.postMessage({ type: 'reloadWindow' })}>Reload VS Code</button></>
              : <>reload each VS Code window (Command Palette: <em>Developer: Reload Window</em>).</>}</li>
          )}
        </ul>
        <div style="color:var(--muted);margin-top:2px">Each line clears on its own once that agent's traces arrive.</div>
      </div>
      <button
        aria-label="Dismiss"
        title="Dismiss"
        onClick={dismiss}
        style="background:none;border:none;color:inherit;opacity:0.7;cursor:pointer;font-size:13px;line-height:1;padding:1px 2px;flex-shrink:0"
      ><IconClose size={12} /></button>
    </div>
  )
}

// Asks, on the background/npx service, whether TraceRoost may set up the user's coding agents
// (src/agentSetupConsent.ts); VS Code asks with a notification instead. A yes or "Don't set up" is
// stored by the server and shared with every other TraceRoost host on the machine; "Not now" only
// hides the banner for this page, so it is back on the next load until answered.
function AgentSetupBanner() {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [notNow, setNotNow] = useState(false)
  // After Don't set up: what skipping costs, until dismissed.
  const [declined, setDeclined] = useState(false)
  if (declined) {
    return (
      <div class="agent-setup-banner" role="status">
        <div style="flex:1">{AGENT_SETUP_DECLINED}</div>
        <button aria-label="Dismiss" class="btn-secondary" onClick={() => setDeclined(false)}>OK</button>
      </div>
    )
  }
  if (!agentSetupPending.value || notNow) return null
  const answer = (choice: 'yes' | 'no') => {
    setBusy(true)
    setFailed(false)
    fetch('/action', { method: 'POST', body: JSON.stringify({ type: 'agentSetup', answer: choice }),
      headers: { 'Content-Type': 'application/json' } })
      .then(r => {
        if (!r.ok) throw new Error(String(r.status))
        agentSetupPending.value = false
        if (choice === 'no') setDeclined(true)
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }
  return (
    <div class="agent-setup-banner" role="region" aria-label="Set up your coding agents">
      <div style="flex:1">
        <strong>{AGENT_SETUP_QUESTION}</strong>
        <div style="margin-top:2px">{AGENT_SETUP_EXPLANATION}</div>
        {failed && <div role="alert" style="margin-top:4px">That didn't go through. Try again, or use Set up agents in Settings.</div>}
        <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap">
          <button class="btn-primary" disabled={busy} onClick={() => answer('yes')}>{AGENT_SETUP_YES}</button>
          <button class="btn-secondary" disabled={busy} onClick={() => setNotNow(true)}>{AGENT_SETUP_NOT_NOW}</button>
          <button class="btn-secondary" disabled={busy} onClick={() => answer('no')}>{AGENT_SETUP_DONT}</button>
        </div>
      </div>
    </div>
  )
}

// Shown while the host's startup pass is still parsing local log history — sessions fill in
// underneath as it goes. See ingestHistoricalLogs in standalone/server.ts and startBatchedLoad in
// extension.ts (via DashboardPanel.setLogIngestProgress).
function LogIngestBanner() {
  const progress = logIngestProgress.value
  if (!progress || progress.total === 0) return null
  const pct = Math.min(100, Math.round((progress.done / progress.total) * 100))
  return (
    <div class="log-ingest-banner" role="status" aria-live="polite">
      <span>Loading traces from local logs… <strong>{progress.done.toLocaleString()}</strong> of {progress.total.toLocaleString()} files</span>
      <div class="log-ingest-banner-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div class="log-ingest-banner-fill" style={`width:${pct}%`} />
      </div>
    </div>
  )
}

function GitCommandStatusBar() {
  const commands = runningGitCommands.value
  if (commands.length === 0) return null
  const current = commands[commands.length - 1]
  return (
    <div
      role="status"
      style="position:sticky;bottom:0;flex-shrink:0;display:flex;align-items:center;gap:5px;padding:2px 8px;font-size:var(--fs-xs);font-family:var(--vscode-editor-font-family,monospace);color:var(--muted);background:var(--vscode-editor-background);border-top:1px solid var(--vscode-panel-border);overflow:hidden;white-space:nowrap"
      title={commands.join('\n')}
    >
      <span style="overflow:hidden;text-overflow:ellipsis">{current}</span>
      {commands.length > 1 && <span style="flex-shrink:0">+{commands.length - 1} more</span>}
    </div>
  )
}

// `color` is the pill's identity color — its border in both states, fed to the shared `.tr-pill`
// class (pills.css) as `--tr-pill-color`. Each agent's is its theme colour from agentColors.ts,
// the same as its row dot and chart bars; 'all' uses var(--fg).
const AGENT_FILTER_OPTIONS: Array<{ value: AgentFilter; label: string; color: string }> = [
  { value: 'all',        label: 'All',      color: 'var(--fg)' },
  { value: 'copilot',    label: 'Copilot',  color: getAgentColorVar('copilot') },
  { value: 'claude_code',label: 'Claude',   color: getAgentColorVar('claude_code') },
  { value: 'codex',      label: 'Codex',    color: getAgentColorVar('codex') },
  { value: 'opencode',   label: 'OpenCode', color: getAgentColorVar('opencode') },
  { value: 'cursor',     label: 'Cursor',   color: getAgentColorVar('cursor') },
  { value: 'antigravity', label: 'Antigravity', color: getAgentColorVar('antigravity') },
  { value: 'gemini',     label: 'Gemini CLI', color: getAgentColorVar('gemini') },
  { value: 'cline',      label: 'Cline',    color: getAgentColorVar('cline') },
]

// `YYYY-MM-DD` date input value + an optional `HH:MM` time input value <-> unix ms, treating both
// as UTC — `since` from its first instant, `until` through its last, when no time is given — same
// convention traceroost-cloud's own custom-range picker uses for the same two bounds, so the two
// products resolve an identical date(+time) string to an identical instant. `time` empty falls
// back to the day-boundary default; given, it's taken as that exact minute instead.
function dateInputToMs(date: string, time: string, edge: 'start' | 'end'): number | undefined {
  if (!date) return undefined
  const iso = time
    ? `${date}T${time}:00.000Z`
    : `${date}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? undefined : ms
}
function msToDateInput(ms: number | undefined): string {
  return ms ? new Date(ms).toISOString().slice(0, 10) : ''
}

const DATE_TIME_INPUT_STYLE =
  'font-size:12px;padding:3px 4px;border:1px solid var(--border);border-radius:4px;background:var(--vscode-input-background,#3c3c3c);color:var(--fg);box-sizing:border-box;flex:1;min-width:0;'

/**
 * Replaces what used to be six always-visible pills with one compact trigger (same footprint as
 * a single pill) that opens a popover on click, so a custom date range doesn't widen the filter
 * bar — the popover floats above the page and is never part of layout flow. Mirrors
 * traceroost-cloud's own TimeRangeControl (trace-filter-controls.tsx) — same <details>/<summary>
 * popover, same preset list on top with a custom range section below it — so both products offer
 * this the same way.
 */
function TimeRangeMenu({ range, onSelectPreset, onApplyCustom }: {
  range: TimeRange
  onSelectPreset: (id: TimePreset) => void
  onApplyCustom: (since: number | undefined, until: number | undefined) => void
}) {
  const rangeSince = range.preset === 'custom' ? range.since : undefined
  const rangeUntil = range.preset === 'custom' ? range.until : undefined
  const [sinceDate, setSinceDate] = useState(() => msToDateInput(rangeSince))
  const [sinceTime, setSinceTime] = useState(() => msToTimeInput(rangeSince, 'start'))
  const [untilDate, setUntilDate] = useState(() => msToDateInput(rangeUntil))
  const [untilTime, setUntilTime] = useState(() => msToTimeInput(rangeUntil, 'end'))
  // Re-syncs the draft inputs whenever the committed range changes from outside this popover
  // (Clear Filters, a preset picked elsewhere) — not just on mount.
  useEffect(() => {
    setSinceDate(msToDateInput(rangeSince))
    setSinceTime(msToTimeInput(rangeSince, 'start'))
    setUntilDate(msToDateInput(rangeUntil))
    setUntilTime(msToTimeInput(rangeUntil, 'end'))
  }, [range.preset, rangeSince, rangeUntil])
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const summaryRef = useRef<HTMLElement>(null)
  // `position: fixed`, not `absolute` — `.time-range-bar` (base.css) sets `overflow-x: auto` so
  // the filter row can scroll horizontally on a narrow panel, and per the CSS spec that silently
  // computes overflow-y to `auto` too, clipping an absolutely-positioned popover at the row's own
  // bottom edge instead of letting it float over the table below. `fixed`'s containing block is
  // the viewport, not that ancestor, so it escapes the clip — the tradeoff is this now measures
  // its own screen position instead of getting it for free from `top: 110%`.
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  function openPopover() {
    const rect = summaryRef.current?.getBoundingClientRect()
    if (rect) setPos({ top: rect.bottom + 4, left: rect.left })
  }

  // A fixed popover doesn't move when the panel scrolls, but its trigger does — rather than
  // tracking scroll to keep them in sync, just close it, same as most menu/combobox widgets do.
  useEffect(() => {
    if (!pos) return
    function close() {
      detailsRef.current?.removeAttribute('open')
      setPos(null)
    }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pos])

  function choosePreset(id: TimePreset) {
    onSelectPreset(id)
    detailsRef.current?.removeAttribute('open')
    setPos(null)
  }
  function applyCustom() {
    if (!sinceDate && !untilDate) return
    onApplyCustom(
      dateInputToMs(sinceDate, sinceTime, 'start'),
      dateInputToMs(untilDate, untilTime, 'end'),
    )
    detailsRef.current?.removeAttribute('open')
    setPos(null)
  }

  return (
    <details
      ref={detailsRef}
      onToggle={(e: Event) => {
        if ((e.currentTarget as HTMLDetailsElement).open) openPopover()
        else setPos(null)
      }}
    >
      {/* Fixed width, not content-sized — "24h" and a custom "Aug 1–Aug 3" label are very
          different lengths, and letting the trigger size to its own label would shift every
          filter after it sideways on each selection (measured ~7px of exactly this jitter in
          tests/ux/evaluate.mjs before this was pinned). Ellipsis truncates whatever doesn't fit
          instead. */}
      <summary ref={summaryRef} style={`list-style:none;cursor:pointer;font-size:11px;padding:3px 8px;border-radius:999px;border:1px solid var(--border);color:${range.preset !== 'all' ? 'var(--accent)' : 'var(--muted)'};display:inline-flex;align-items:center;gap:2px;width:96px;box-sizing:border-box`}>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">{timeRangeLabel(range)}</span>
        <span style="flex-shrink:0;display:inline-flex" aria-hidden="true"><IconChevron direction="down" size={10} /></span>
      </summary>
      {/* class="tr-time-popover" — this panel and its contents mount/unmount with open/close,
          which is expected, real UI motion (a user opened it), not jank; excluded from
          tests/ux/evaluate.mjs's stationary-element check the same way .tr-trailing-controls
          already is, for the same reason. `position: fixed` + `pos` (measured on open, see
          above) rather than `top: 110%` — see openPopover's own comment for why. */}
      {pos && (
      <div class="tr-time-popover" style={`position:fixed;top:${pos.top}px;left:${pos.left}px;z-index:10;width:220px;border:1px solid var(--border);border-radius:6px;background:var(--card-bg);padding:8px;box-shadow:0 2px 8px rgba(0,0,0,0.3)`}>
        <div style="display:flex;flex-direction:column;gap:1px">
          {TIME_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => choosePreset(p.id)}
              style={`text-align:left;font-size:12px;padding:4px 6px;border-radius:4px;border:none;width:100%;cursor:pointer;background:${range.preset === p.id ? 'var(--vscode-button-background)' : 'transparent'};color:${range.preset === p.id ? 'var(--vscode-button-foreground)' : 'inherit'}`}
            >{p.label}</button>
          ))}
        </div>
        <div style="border-top:1px solid var(--border);margin-top:6px;padding-top:8px">
          <div style="font-size:var(--fs-xs);color:var(--muted);text-transform:uppercase;letter-spacing:.3px;margin-bottom:4px">Custom range</div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;flex-direction:column;gap:2px">
              <span style="font-size:var(--fs-xs);color:var(--muted)">Since</span>
              <div style="display:flex;gap:4px">
                <input
                  type="date"
                  aria-label="Custom range start date"
                  value={sinceDate}
                  max={untilDate || undefined}
                  onInput={e => setSinceDate((e.target as HTMLInputElement).value)}
                  style={DATE_TIME_INPUT_STYLE}
                />
                {/* Optional — only combined with the date above if both are set; a time typed
                    with no date has nothing to anchor to and is dropped, not sent as-is. */}
                <input
                  type="time"
                  aria-label="Custom range start time (optional)"
                  value={sinceTime}
                  onInput={e => setSinceTime((e.target as HTMLInputElement).value)}
                  style={`${DATE_TIME_INPUT_STYLE}flex:none;width:76px`}
                />
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:2px">
              <span style="font-size:var(--fs-xs);color:var(--muted)">Until</span>
              <div style="display:flex;gap:4px">
                <input
                  type="date"
                  aria-label="Custom range end date"
                  value={untilDate}
                  min={sinceDate || undefined}
                  onInput={e => setUntilDate((e.target as HTMLInputElement).value)}
                  style={DATE_TIME_INPUT_STYLE}
                />
                <input
                  type="time"
                  aria-label="Custom range end time (optional)"
                  value={untilTime}
                  onInput={e => setUntilTime((e.target as HTMLInputElement).value)}
                  style={`${DATE_TIME_INPUT_STYLE}flex:none;width:76px`}
                />
              </div>
            </div>
            <button
              type="button"
              disabled={!sinceDate && !untilDate}
              onClick={applyCustom}
              style={`font-size:12px;padding:4px 6px;border-radius:4px;border:1px solid var(--accent);background:color-mix(in srgb, var(--accent) 14%, transparent);color:var(--accent);cursor:${sinceDate || untilDate ? 'pointer' : 'not-allowed'};opacity:${sinceDate || untilDate ? 1 : 0.5}`}
            >Apply</button>
          </div>
        </div>
      </div>
      )}
    </details>
  )
}

function TimeRangePicker({ hideAgentFilter = false }: { hideAgentFilter?: boolean }) {
  const range = timeRange.value
  const agent = selectedAgentFilter.value
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)
  const responseTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  function fireSearch(r: typeof timeRange.value) {
    if (r.preset === 'all') {
      rangedSearchResults.value = null
      setLoading(false)
      setSearchError(null)
      if (responseTimeout.current) clearTimeout(responseTimeout.current)
      return
    }
    const ext = vscode
    if (!ext) {
      setSearchError('Extension offline: time range filtering unavailable')
      setLoading(false)
      return
    }
    setLoading(true)
    setSearchError(null)
    if (debounce.current) clearTimeout(debounce.current)
    if (responseTimeout.current) clearTimeout(responseTimeout.current)
    debounce.current = setTimeout(() => {
      ext.postMessage({
        type: 'searchSessions',
        query: { since: r.since, until: r.until, limit: CHART_MAX, orderBy: 'start_time', orderDir: 'DESC' },
        context: 'timeRange',
      })
      responseTimeout.current = setTimeout(() => {
        setLoading(false)
        setSearchError('No response from extension')
      }, 5000)
    }, 120)
  }

  function selectPreset(id: typeof range.preset) {
    const r = makeTimeRange(id)
    timeRange.value = r
    fireSearch(r)
  }

  // Clear loading indicator and timeout when results arrive
  useEffect(() => {
    if (rangedSearchResults.value !== null) {
      setLoading(false)
      setSearchError(null)
      if (responseTimeout.current) { clearTimeout(responseTimeout.current); responseTimeout.current = null }
    }
  }, [rangedSearchResults.value])

  // Agent pills: "All" plus only the agents loaded traces have (state.ts availableAgents, which
  // also keeps a selected agent listed), in AGENT_FILTER_OPTIONS order. The row is hidden when
  // there is nothing to choose between — see showAgentFilter.
  const agentsWithPills = new Set<AgentFilter>(['all', ...availableAgents.value])
  const agentOptions = AGENT_FILTER_OPTIONS.filter(o => agentsWithPills.has(o.value))

  return (
    <div class="time-range-bar" role="group" aria-label="Time and agent filters" style="display:flex;align-items:center;gap:0;padding:0 8px 6px;background:var(--vscode-editor-background);border-bottom:1px solid var(--vscode-panel-border);flex-shrink:0">
      {/* Time presets + custom range, collapsed into one popover trigger so a custom
          date range never widens this bar — see TimeRangeMenu above. */}
      <span style="font-size:var(--fs-xs);color:var(--muted);margin-right:6px;white-space:nowrap;text-transform:uppercase;letter-spacing:.3px">Time</span>
      <TimeRangeMenu
        range={range}
        onSelectPreset={selectPreset}
        onApplyCustom={(since, until) => {
          const r = makeCustomTimeRange(since, until)
          timeRange.value = r
          fireSearch(r)
        }}
      />

      {/* Agent filter — hidden on tabs that don't need it, and when at most one agent has data
          and no agent is selected (showAgentFilter). */}
      {!hideAgentFilter && showAgentFilter.value && (
        <div class="tr-agent-filter" style="display:flex;gap:3px;align-items:center;margin-left:20px">
          <span style="font-size:var(--fs-xs);color:var(--muted);margin-right:4px;white-space:nowrap;text-transform:uppercase;letter-spacing:.3px">Agent</span>
          {agentOptions.map(o => (
            <button
              key={o.value}
              class="tr-pill"
              aria-pressed={agent === o.value}
              onClick={() => { selectedAgentFilter.value = o.value }}
              style={`--tr-pill-color:${o.color}`}
            >{o.label}</button>
          ))}
        </div>
      )}

      {/* Every other filter (Prompt, Language, Repo, Outcome, Source, From) sits behind one
          "Filters (n)" button, with the active ones as removable chips beside it. */}
      {!hideAgentFilter && <FiltersControl />}

      {/* Search status/loading stay grouped together, immediately after the last filter control
          (no margin-left:auto) so there's no dead gap before them. Clear Filters and trace paging
          live in their own row below the filter bars (FilterActionsBar) rather than here, so they
          read as acting on the whole filter stack rather than looking scoped to just this row. */}
      <span class="tr-trailing-controls" style="display:flex;align-items:center;gap:8px;font-size:11px;color:var(--muted);white-space:nowrap">
        <span role="status" class="range-status" title={searchError ?? undefined}>
          {searchError ? <><IconWarning size={11} /> {searchError}</> : ''}
        </span>

        {loading && (
          <span style="display:inline-flex;color:var(--accent)" role="status" aria-label="Refreshing" title="Refreshing this time range">
            <IconSpinner />
          </span>
        )}
      </span>
    </div>
  )
}

// Clear Filters + trace paging, on their own row directly above the table — pulled out of
// TimeRangePicker's trailing controls (where they used to live) so they read as acting on every
// filter (Time, Agent and everything behind the Filters button) instead of on just one of them.
// Paging mirrors the table's own footer in Sessions.tsx exactly (same styling, same sessionsPage
// signal) so the two never disagree; kept mounted for short/empty results so the row stays steady.
function FilterActionsBar() {
  const tab = normalizeTabId(activeTab.value)
  const showReset = tab !== 'help'
  // Pagination only makes sense for the Sessions tab's own table — every other tab sharing this
  // row has no notion of "pages."
  const showPaging = tab === 'sessions'
  const sessionCount = filteredSessions.value.length
  const { page: sessPage, totalPages: sessTotalPages, pageSize: sessPageSize } = showPaging
    ? getSessionsPagination(sessionCount)
    : { page: 0, totalPages: 1, pageSize: 0 }
  const rangeStart = sessionCount === 0 ? 0 : sessPage * sessPageSize + 1
  const rangeEnd = Math.min((sessPage + 1) * sessPageSize, sessionCount)

  const isFiltered = sessionTextFilter.value !== '' ||
    evidenceSessionIds.value !== null ||
    selectedAgentFilter.value !== 'all' ||
    languageFilter.value !== 'all' ||
    initiatorFilter.value !== 'all' ||
    dataSourceFilter.value !== 'all' ||
    captureFilter.value !== 'all' ||
    workspaceFilter.value !== '' ||
    outcomeFilter.value !== 'all' ||
    sessionLimit.value !== 25 ||
    timeRange.value.preset !== 'all' ||
    sessionSortKey.value !== 'start_time' ||
    sessionSortDir.value !== 'desc'


  if (!showReset && !showPaging) return null

  return (
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;font-size:11px;color:var(--muted);white-space:nowrap;border-bottom:1px solid var(--vscode-panel-border);flex-shrink:0">
      <span style="display:flex;align-items:center;gap:8px">
        {showReset && (
          <button
            class="tr-reset-btn"
            disabled={!isFiltered}
            onClick={clearTraceFilters}
            style={
              isFiltered
                ? 'border:1px solid var(--accent);background:color-mix(in srgb, var(--accent) 14%, transparent);color:var(--accent)'
                : 'border:1px solid var(--vscode-panel-border);background:transparent;color:var(--muted)'
            }
          >Clear Filters</button>
        )}
        {showPaging && (
          <button
            class="tr-reset-btn"
            title="Export the traces that match your filters, redacted or in full"
            aria-expanded={exportOpen.value}
            onClick={() => { exportOpen.value = true }}
            style="border:1px solid var(--vscode-panel-border);background:transparent;color:var(--fg)"
          >Export…</button>
        )}
      </span>

      {showPaging && (
        <span style="display:flex;align-items:center;gap:8px">
          <span style="display:inline-block;min-width:23ch;font-variant-numeric:tabular-nums">Showing {rangeStart}–{rangeEnd} of {sessionCount}</span>
          <PageSizeSelect />
          <SessionsPager page={sessPage} totalPages={sessTotalPages} />
        </span>
      )}
    </div>
  )
}


// Mirrors traceroost-cloud's own `FilterPills` (src/app/(protected)/[org]/traces/traces-table.tsx)
// almost line for line — both render the shared `.tr-pill` class from pills.css.
function FilterPills<T extends string>({ options, value, onChange, labelledBy }: {
  options: Array<{ value: T; label: string; color: string; title?: string }>
  value: T
  onChange: (v: T) => void
  labelledBy?: string
}) {
  return (
    <div role="group" aria-labelledby={labelledBy} style="display:flex;flex-wrap:wrap;gap:3px">
      {options.map(o => (
        <button
          key={o.value}
          class="tr-pill"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          style={`--tr-pill-color:${o.color}`}
          title={o.title}
        >{o.label}</button>
      ))}
    </div>
  )
}


// The local-git equivalent of traceroost-cloud's own Outcome filter. Every other filter works on
// data every session already carries; this one doesn't — classifySessionOutcome (src/gitOutcome.ts)
// shells out to git per changed file, so it's normally computed lazily, one session at a time, only
// once that session's Files view opens (see SessionDetail in Sessions.tsx). Turning this filter on
// needs it for every candidate session up front instead, so it requests git outcomes for the
// current candidate set here — capped and staggered by requestGitOutcomesFor (state.ts) rather than
// firing everything at once. Lives in the always-mounted filter bar, not the Filters popover, so it
// keeps running with the popover closed. Returns how many outcomes are still resolving.
function useOutcomeResolution(): number {
  const filter = outcomeFilter.value
  const candidates = preOutcomeFilteredSessions.value
  const outcomes = gitOutcomes.value
  const deferred = deferredGitOutcomeSessionIds.value

  useEffect(() => {
    if (filter === 'all') return
    requestGitOutcomesFor(candidates)
  }, [filter, candidates])

  // When the Outcome filter itself is engaged, every candidate must resolve before the filter can
  // show accurate results — the effect above eagerly fetches the whole candidate set, so track
  // pending count against it. When the filter is off ('all'), nothing is eagerly fetched beyond
  // the Traces table's own current page (its own effect, Sessions.tsx) — track pending count
  // against just that page, and only while its Outcome column is actually visible, so the spinner
  // reflects real in-flight requests instead of spinning forever over off-screen sessions nothing
  // is fetching.
  const tab = normalizeTabId(activeTab.value)
  const showsOutcomeColumn = tab === 'sessions' && hasAnyWorkspace.value
  // Excludes deferred sessions (still inside their active-session grace window, see
  // deferredGitOutcomeSessionIds in state.ts) — the spinner should reflect actual git CLI
  // classification work in flight, not a session that's just waiting out a timer.
  if (filter !== 'all') {
    return candidates.filter(s => outcomes[s.sessionId] === undefined && !deferred.has(s.sessionId)).length
  }
  if (showsOutcomeColumn) {
    const { page, pageSize } = getSessionsPagination(filteredSessions.value.length)
    const pageSessions = filteredSessions.value.slice(page * pageSize, (page + 1) * pageSize)
    return pageSessions.filter(s => outcomes[s.sessionId] === undefined && !deferred.has(s.sessionId)).length
  }
  return 0
}


function FiltersControl() {
  const open = filtersOpen.value
  const btnRef = useRef<HTMLButtonElement>(null)
  const pendingCount = useOutcomeResolution()
  const chips = activeSecondaryFilters()
  const n = chips.length

  // Resolves each known workspace's git repo hash (repoKey.ts's repoHash, the same one
  // traceroost-cloud shows in its own Repo column) up front, so the Repo filter can match a pasted
  // hash as soon as it's typed rather than only after some other view has requested it.
  useEffect(() => {
    availableWorkspaces.value.forEach(ws => requestRepoHash(ws))
  }, [availableWorkspaces.value])

  return (
    <div class="tr-filters" style="display:flex;align-items:center;gap:4px;margin-left:20px">
      <button
        ref={btnRef}
        type="button"
        class={'tr-filters-btn' + (n > 0 ? ' active' : '')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? 'tr-filters-popover' : undefined}
        onClick={() => { filtersOpen.value = !open }}
        title="Prompt, Language, Repo, Outcome, Source and From filters"
      >
        <span>Filters{n > 0 ? ` (${n})` : ''}</span>
        <IconChevron direction="down" size={10} />
      </button>
      {/* Fixed-size slot, always present, so the spinner popping in/out while git outcomes resolve
          never shifts the chips next to it. */}
      <span
        style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex-shrink:0;color:var(--muted)"
        role={pendingCount > 0 ? 'status' : undefined}
        aria-label={pendingCount > 0 ? `Resolving ${pendingCount} outcome${pendingCount !== 1 ? 's' : ''} from git` : undefined}
        title={pendingCount > 0 ? `Resolving ${pendingCount} outcome${pendingCount !== 1 ? 's' : ''} from git…` : undefined}
      >
        {pendingCount > 0 && <IconSpinner />}
      </span>
      {chips.map(c => (
        <span key={c.key} class="tr-filter-chip">
          <span class="tr-filter-chip-text" title={`${c.label}: ${c.value}`}>{c.label}: {c.value}</span>
          <button type="button" aria-label={`Remove ${c.label} filter`} onClick={c.clear}><IconClose size={10} /></button>
        </span>
      ))}
      {open && <FiltersPopover anchor={btnRef} />}
    </div>
  )
}

const FILTERS_POPOVER_WIDTH = 340

// The Filters button's popover. Mounted only while open, so useDialog's focus-in / Tab-wrap /
// Escape / focus-back-to-the-button run for its whole lifetime. `position: fixed` and measured
// from the button, like TimeRangeMenu's popover, because .time-range-bar scrolls horizontally and
// would clip an absolutely-positioned child; it follows the button on resize and page scroll
// rather than closing, so a phone's on-screen keyboard (a resize) doesn't dismiss it mid-typing.
function FiltersPopover({ anchor }: { anchor: { current: HTMLElement | null } }) {
  const close = () => { filtersOpen.value = false }
  const ref = useDialog<HTMLDivElement>(true, close)
  function measure(): { top: number; left: number; width: number; maxHeight: number } | null {
    const rect = anchor.current?.getBoundingClientRect()
    if (!rect) return null
    const width = Math.min(FILTERS_POPOVER_WIDTH, window.innerWidth - 16)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const top = rect.bottom + 4
    return { top, left, width, maxHeight: Math.max(160, window.innerHeight - top - 8) }
  }
  // Measured on the first render, not in an effect: useDialog moves focus in as soon as this
  // mounts, and a still-hidden popover can't take it.
  const [pos, setPos] = useState(measure)

  useEffect(() => {
    function place() {
      const next = measure()
      if (next) setPos(next)
    }
    function onScroll(e: Event) {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return
      place()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [])

  // A caller that opened this to reach one field (the Advisor's "Choose repo") gets focus there
  // instead of on the first control — runs after useDialog's own focus-in above.
  useEffect(() => {
    const id = filtersFocusField.peek()
    if (!id) return
    filtersFocusField.value = null
    const el = document.getElementById(id) as HTMLElement | null
    el?.focus({ preventScroll: true })
  }, [])

  const info = repoInfo.value
  // Repo suggestions — each distinct repo's git-derived name (falling back to a path-derived guess
  // until its repoInfo resolves), deduplicated since two workspaces can point at the same repo. A
  // <datalist> keeps the input itself plain freeform text (matchesRepoQuery still does the actual
  // filtering), it just also offers these as clickable suggestions.
  const repoOptions = [...new Set(availableWorkspaces.value.map(ws => info[ws]?.name ?? shortWorkspaceName(ws)))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))

  return (
    <>
      <div class="tr-filters-backdrop" onClick={close} />
      <div
        ref={ref}
        id="tr-filters-popover"
        class="tr-filters-popover"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tr-filters-title"
        style={pos ? `top:${pos.top}px;left:${pos.left}px;width:${pos.width}px;max-height:${pos.maxHeight}px` : 'visibility:hidden'}
      >
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
          <h2 id="tr-filters-title" class="tr-filters-title">Filters</h2>
          <button
            type="button"
            onClick={close}
            style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:18px;padding:0 4px;line-height:1"
            title="Close (Esc)"
            aria-label="Close filters"
          ><IconClose size={14} /></button>
        </div>
        <div class="tr-filters-grid">
          {/* Prompt — substring match against the trace's captured prompt text, Trace ID or its
              display hash. */}
          <label for="tr-filter-prompt">Prompt</label>
          <input
            id="tr-filter-prompt"
            type="text"
            class={'tr-header-input' + (sessionTextFilter.value.trim() !== '' ? ' active' : '')}
            placeholder="Text or Trace ID"
            value={sessionTextFilter.value}
            onInput={e => { evidenceSessionIds.value = null; evidenceSessionPrompt.value = null; sessionTextFilter.value = (e.target as HTMLInputElement).value }}
          />
          <span />
          <label class="tr-filter-check" title="Also match the agent's replies and thinking, the tool calls it made and the results it got back, and errors">
            <input
              type="checkbox"
              checked={conversationSearchOn.value}
              onChange={e => { conversationSearchOn.value = (e.target as HTMLInputElement).checked }}
            />
            {' '}Search whole conversations
            {conversationSearchOn.value && conversationMatches.value !== null && conversationMatches.value.text === sessionTextFilter.value.trim().toLowerCase() && (
              <span style="color:var(--muted)"> ({conversationMatches.value.bySession.size} match{conversationMatches.value.bySession.size === 1 ? '' : 'es'})</span>
            )}
          </label>

          {/* Language — only the languages loaded traces actually have (availableLanguages), so a
              <select> rather than pills. Matches a trace whose primary or secondary language is
              the one picked. */}
          <label for="tr-filter-language">Language</label>
          <select
            id="tr-filter-language"
            class={'tr-header-input' + (languageFilter.value !== 'all' ? ' active' : '')}
            value={languageFilter.value}
            onChange={e => { languageFilter.value = (e.target as HTMLSelectElement).value as LanguageFilter }}
            title="Traces whose primary or secondary language is this one, derived from the code files the agent read or changed"
          >
            <option value="all">All</option>
            {availableLanguages.value.map(id => <option key={id} value={id}>{LANGUAGE_LABELS[id]}</option>)}
          </select>

          {/* Repo — freeform match against a workspace's git-derived repo name or hash
              (matchesRepoQuery, state.ts; hashes prefetched by FiltersControl). Hidden when
              there's only one workspace since there'd be nothing to narrow. */}
          {availableWorkspaces.value.length > 1 && (
            <>
              <label for="tr-filter-repo">Repo</label>
              <span>
                <input
                  id="tr-filter-repo"
                  type="text"
                  list="tr-repo-options"
                  class={'tr-header-input' + (workspaceFilter.value.trim() !== '' ? ' active' : '')}
                  placeholder="All"
                  value={workspaceFilter.value}
                  onInput={e => {
                    // "All" from the list (or typed) means no repo filter, not a repo named "All".
                    const v = (e.target as HTMLInputElement).value
                    workspaceFilter.value = v.trim().toLowerCase() === REPO_ALL.toLowerCase() ? '' : v
                  }}
                  title="All repos by default. Pick one from the list, or type a repo's name or hash to narrow."
                  style="width:100%"
                />
                <datalist id="tr-repo-options">
                  <option value={REPO_ALL} />
                  {repoOptions.map(name => <option key={name} value={name} />)}
                </datalist>
              </span>
            </>
          )}

          <span id="tr-filter-outcome-label">Outcome</span>
          <FilterPills
            labelledBy="tr-filter-outcome-label"
            options={OUTCOME_FILTER_OPTIONS}
            value={outcomeFilter.value}
            onChange={v => { outcomeFilter.value = v }}
          />

          <span id="tr-filter-source-label">Source</span>
          <FilterPills
            labelledBy="tr-filter-source-label"
            options={DATA_SOURCE_FILTER_OPTIONS.map(o => ({ ...o, title: o.value === 'all' ? 'Show all data sources' : o.value === 'otel' ? 'OpenTelemetry traces only' : 'Log-file traces only' }))}
            value={dataSourceFilter.value}
            onChange={v => { dataSourceFilter.value = v }}
          />

          <span id="tr-filter-capture-label">Capture</span>
          <FilterPills
            labelledBy="tr-filter-capture-label"
            options={CAPTURE_FILTER_OPTIONS}
            value={captureFilter.value}
            onChange={v => { captureFilter.value = v }}
          />

          <span id="tr-filter-from-label">From</span>
          <FilterPills
            labelledBy="tr-filter-from-label"
            options={INITIATOR_FILTER_OPTIONS.map(o => ({ ...o, title: o.value === 'all' ? 'Show all traces' : o.value === 'user' ? 'Human-typed prompts only' : 'Agent-spawned sub-tasks and non-interactive claude -p calls' }))}
            value={initiatorFilter.value}
            onChange={v => { initiatorFilter.value = v }}
          />
        </div>
      </div>
    </>
  )
}

// Only the evidence-view banner remains here — every other filter is on TimeRangePicker's row or
// in its Filters popover (FiltersControl), above.
function SearchFilterBar() {
  const evIds = evidenceSessionIds.value
  if (evIds === null) return null

  return (
    <div style="display:flex;align-items:center;gap:6px;padding:4px 8px;background:#4fc3f711;border-bottom:1px solid #4fc3f733;flex-shrink:0">
      <span style="font-size:var(--fs-xs);color:var(--vscode-textLink-foreground, #4fc3f7);white-space:nowrap;flex-shrink:0">Showing {evIds.size} trace{evIds.size !== 1 ? 's' : ''} {evidenceSessionLabel.value}</span>
      {evidenceSessionPrompt.value && (
        <span
          style="font-size:var(--fs-xs);color:var(--vscode-textLink-foreground, #4fc3f7);opacity:0.75;font-style:italic;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0"
          title={evidenceSessionPrompt.value}
        >"{evidenceSessionPrompt.value}"</span>
      )}
      <button
        onClick={() => { evidenceSessionIds.value = null; evidenceSessionPrompt.value = null }}
        style="margin-left:auto;flex-shrink:0;background:none;border:1px solid #4fc3f766;border-radius:3px;color:var(--vscode-textLink-foreground, #4fc3f7);cursor:pointer;font-size:var(--fs-xs);padding:2px 8px;white-space:nowrap"
      >Show all traces</button>
    </div>
  )
}

// Each Tab reads activeTab.value independently so the active class stays correct
// regardless of what caused (or didn't cause) the parent component to re-render.
function Tab({ id, label }: { id: string; label: string; title?: string }) {
  const isActive = normalizeTabId(activeTab.value) === id
  return (
    <button
      class={'tab' + (isActive ? ' active' : '')}
      data-tab={id}
      aria-current={isActive ? 'page' : undefined}
      onClick={() => { activeTab.value = id }}
    >
      {label}
    </button>
  )
}
