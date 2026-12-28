import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { isDeepStrictEqual } from 'util'
import * as vscode from 'vscode'
import { OtlpCollector } from './otlpCollector'
import { detectPortOwner, serviceDashboardUrl } from './portResolver'
import { SessionStore } from './sessionStore'
import { SidebarPanel } from './sidebarPanel'
import { DashboardPanel } from './dashboardPanel'
import { autoConfigureCopilot, autoConfigureClaudeCode, autoConfigureCodex, copilotUserSettings, readCopilotFileSettings, removeCopilotSetup, type ConfigResult, type SetupMode } from './autoConfig'
import { changedFiles, describeRemoval, removeAgentSetupFiles, type AgentRemoval } from './agentSetupRemoval'
import { detectAgentSetupOwner, postServiceAction, type AgentSetupOwner } from './serviceOwnership'
import { AGENT_SETUP_DECLINED, AGENT_SETUP_DONT, AGENT_SETUP_EXPLANATION, AGENT_SETUP_NOT_NOW, AGENT_SETUP_QUESTION, AGENT_SETUP_YES, leftAloneMessage, readAgentSetupAnswer, writeAgentSetupAnswer } from './agentSetupConsent'
import { exportSpans, exportSpansRedacted } from './exportData'
import { openDatabase, TraceRoostDb } from './database/db'
import { DatabaseReader, openReadonlySnapshot } from './database/reader'
import { DatabaseWriter } from './database/writer'
import { migrateGlobalStateToSqlite } from './database/migration'
import { runRetention } from './database/retention'
import { PlanUsageService, getPlanUsageService, setPlanUsageService } from './planUsage/planUsageService'
import { SessionRepository } from './sessionRepository'
import { summarizeSpans, summarizeTraces } from './spanSummarizer'
import { LogReader, findClaudeTranscripts } from './logReader'
import { ClaudeTurnJoiner, setClaudeTurnJoiner, joinHoldMsFromEnv } from './claudeTurnJoin'
import { ClaudeJoinRepository } from './database/claudeJoinRepository'
import { restoreLogFileState, writeLogFileState } from './logFileState'
import { detectLoopSignals, setExperimentalSignals } from './loopDetector'
import { computeOneShotStats } from './oneShotRate'
import { startMcpHttpServer } from './mcpServer'
import { InstructionRepository } from './database/instructionRepository'
// TraceRoost Cloud (org link + upload) — only ever through this seam; see cloudBridge.ts.
import { cloud, type ForwardSchedulerHandle } from './cloudBridge'
import { ReconciliationService } from './reconcile/reconciliationService'
import { startBackgroundReconciliation, type BackgroundWatcher } from './reconcile/backgroundWatcher'
import { KeyedDebouncer } from './reconcile/keyedDebouncer'
import { createSessionForwarder } from './sessionForwarder'
import { matchesTraceId } from './traceIdentity'
import { TraceHorizon } from './traceHorizon'
import { HistoryReadiness } from './historyReadiness'
import { decidePipeline } from './ownerGate'
import { logLevel } from './logLevel'
import { agentKeyLabel } from './adapters/registry'
import { adapterHealth, persistAdapterHealth, restoreAdapterHealth } from './adapters/health'
import { configureProjectAccess } from './projectAccess'
import { AgentRestartTracker } from './agentRestart'

let collector: OtlpCollector | undefined
let store: SessionStore | undefined
let outputChannel: vscode.OutputChannel | undefined
let traceRoostDb: TraceRoostDb | undefined
let writer: DatabaseWriter | undefined
let repository: SessionRepository | undefined
let reconciliationService: ReconciliationService | undefined
let backgroundWatcher: BackgroundWatcher | undefined
// Coalesces bursty live onUpdate ticks for the same session before checking whether its rollup
// content changed (live trace reconciliation) -- see keyedDebouncer.ts's doc comment for why: each check
// rebuilds the payload via real `git` subprocesses.
const contentChangeDebouncer = new KeyedDebouncer(3_000, 30_000)
// How long reconciliation revision changes are collected before being forwarded as one batch.
const REVISION_FORWARD_BATCH_MS = 1_000
let logReaderTimer: ReturnType<typeof setInterval> | undefined
let runLogScanFn: (() => void) | undefined
let forwardScheduler: ForwardSchedulerHandle | undefined
// Forwards a session whose content changed — a live OTLP update or a log-scan result — to the
// cloud; see sessionForwarder.ts. A hard no-op unless an org is linked.
const forwardChangedSessionUngated = createSessionForwarder({
  cloud,
  reconciliation: () => reconciliationService,
  debouncer: contentChangeDebouncer,
  drainSoon: () => forwardScheduler?.drainSoon(),
  log: m => outputChannel?.appendLine(m),
})
// Only the window that owns the database forwards (ownerGate.ts): elsewhere the revision a forward
// would carry comes from a counter in a copy that is never saved. Read on every call — a viewer
// window becomes the owner when the owning window closes.
const ownsPipeline = () => !!traceRoostDb && traceRoostDb.isOwner && !traceRoostDb.loadError
const forwardChangedSession: typeof forwardChangedSessionUngated = (card) => {
  if (ownsPipeline()) forwardChangedSessionUngated(card)
}
// What the manifest may claim the database holds in full (src/traceHorizon.ts) — moved forward
// by "clear all data". Set once the global storage dir is known.
let traceHorizon: TraceHorizon | undefined

// ── Cross-window sync ────────────────────────────────────────────────────────

const LAST_WRITE_FILENAME = 'last-write.json'

function writeLastWriteSignal(storageUri: vscode.Uri): void {
  try {
    const filePath = path.join(storageUri.fsPath, LAST_WRITE_FILENAME)
    fs.writeFileSync(filePath, JSON.stringify({ lastWriteMs: Date.now() }))
  } catch { /* non-fatal — cross-window signal only */ }
}

function readLastWriteMs(storageUri: vscode.Uri): number {
  try {
    const filePath = path.join(storageUri.fsPath, LAST_WRITE_FILENAME)
    const raw = fs.readFileSync(filePath, 'utf8')
    return (JSON.parse(raw) as { lastWriteMs: number }).lastWriteMs ?? 0
  } catch {
    return 0
  }
}

const SETUP_HELP_BUTTON = 'Open Setup Help'
const SHOW_LOG_BUTTON = 'Show Log'
const RELOAD_VSCODE_BUTTON = 'Reload VS Code'

/** Opens the dashboard on Help → Setup (Manual Configuration lists every agent's settings). */
function openSetupHelp(): void {
  void vscode.commands.executeCommand('traceRoost.openDashboard')
  // Same delay the deep-link handlers use, so a panel opened just now has its webview listening.
  setTimeout(() => DashboardPanel.switchToTab('help', 'help-config'), 250)
}

/** Reveals the TraceRoost output channel — the "Show Log" button on errors that say more there. */
function showLog(): void {
  outputChannel?.show(true)
}

/** "Open Service Dashboard": opens the background service's dashboard (with its access token when
 *  it binds beyond loopback) once it is confirmed listening. A stale ports.json or a stopped
 *  service would otherwise open a dead or wrong page, so say so instead. */
async function openServiceDashboard(otlpPort: number): Promise<void> {
  const url = await serviceDashboardUrl(otlpPort)
  if (url) {
    await vscode.env.openExternal(vscode.Uri.parse(url))
    return
  }
  outputChannel?.appendLine(
    `Open Service Dashboard: no TraceRoost dashboard answered on the ports in ~/.traceroost/ports.json or config.json. ` +
    `Run \`traceroost service status\` for the service's address, or \`traceroost service start\` if it has stopped.`,
  )
  const choice = await vscode.window.showWarningMessage(
    "TraceRoost: the background service's dashboard isn't answering. `traceroost service status` shows its address.",
    SHOW_LOG_BUTTON,
  )
  if (choice === SHOW_LOG_BUTTON) showLog()
}

/** The file each agent's setup edits, as named to the user and as opened by "Show Changes".
 *  Copilot's settings live in VS Code's own user settings (written through the settings API). */
function agentConfigFiles(): Record<'copilot' | 'claude' | 'codex', { label: string; open: () => Thenable<unknown> }> {
  const home = os.homedir()
  const claudePath = path.join(home, '.claude', 'settings.json')
  const codexPath = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')
  const tilde = (p: string) => p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p
  const openFile = (p: string) => vscode.window.showTextDocument(vscode.Uri.file(p), { preview: false })
  return {
    copilot: { label: 'your VS Code user settings', open: () => vscode.commands.executeCommand('workbench.action.openSettingsJson') },
    claude: { label: tilde(claudePath), open: () => openFile(claudePath) },
    codex: { label: tilde(codexPath), open: () => openFile(codexPath) },
  }
}

// ── Activate ─────────────────────────────────────────────────────────────────

export async function activate(context: vscode.ExtensionContext) {
  // VS Code already has access to the folders opened in it, so the extension keeps reading projects
  // in macOS cloud storage (OneDrive, Dropbox…) — only the desktop app / standalone server skips
  // them (src/projectAccess.ts).
  configureProjectAccess({ host: 'extension' })
  setExperimentalSignals(vscode.workspace.getConfiguration('traceRoost').get<boolean>('experimentalSignals', false))
  outputChannel = vscode.window.createOutputChannel('TraceRoost')
  context.subscriptions.push(outputChannel)
  DashboardPanel.log = (msg) => outputChannel?.appendLine(msg)
  outputChannel.appendLine(`TraceRoost activating… (v${context.extension.packageJSON.version})`)

  // ── Duplicate-install guard ─────────────────────────────────────────────────
  // The published listing (`agentlens.agentlens-dashboard`) and a local build
  // (`traceroost.traceroost` — package.json's id, unpublished until the extension-id
  // cutover) would register the same commands, the same `traceroost` view container,
  // and two collectors fighting over the OTLP/MCP ports. The local build stands down
  // and the published copy asks the user to remove the local one — see
  // handleDuplicateInstall below.
  if (await handleDuplicateInstall(context)) { return }

  // This host's trace store — its cloud host id lives beside the database, so the extension and
  // the standalone server (one shared link) each reconcile only their own traces.
  cloud.setHostStore(context.globalStorageUri.fsPath)
  traceHorizon = new TraceHorizon(context.globalStorageUri.fsPath)

  // ── Database ────────────────────────────────────────────────────────────────
  try {
    traceRoostDb = await openDatabase(
      context.globalStorageUri.fsPath,
      context.extensionUri.fsPath,
      (msg) => outputChannel!.appendLine(msg),
    )
    context.subscriptions.push(traceRoostDb)
    outputChannel.appendLine('TraceRoost database initialized.')
    if (traceRoostDb.loadError) {
      void vscode.window.showErrorMessage(
        `TraceRoost: Could not read the existing trace database (${traceRoostDb.loadError}). History is unavailable in this window and nothing will be saved over it. The TraceRoost log has details.`,
        SHOW_LOG_BUTTON,
      ).then(choice => { if (choice === SHOW_LOG_BUTTON) showLog() })
    } else if (!traceRoostDb.isOwner) {
      // Another window owns writes to the shared database file (see TraceRoostDb) — this window
      // only reads it, so it can never overwrite that window's newer history with a stale copy.
      outputChannel.appendLine('TraceRoost database is owned by another window; this window is read-only on disk.')
    }
  } catch (err) {
    outputChannel.appendLine(`Failed to initialize database: ${err}`)
  }

  // ── Session store ────────────────────────────────────────────────────────────
  try {
    store = new SessionStore(context)
  } catch (err) {
    outputChannel.appendLine(`Failed to initialize the trace store: ${err}`)
    void vscode.window.showErrorMessage('TraceRoost: Failed to initialize the trace store.', SHOW_LOG_BUTTON)
      .then(choice => { if (choice === SHOW_LOG_BUTTON) showLog() })
    return
  }

  // A Claude OTEL interaction takes its transcript turn's key through this join (stable trace
  // identity — see claudeTurnJoin.ts); every summarizeSpans() reads it. Its decisions persist in
  // the database (claude_join), so they hold across restarts too.
  let claudeJoins: ClaudeJoinRepository | undefined
  if (traceRoostDb) {
    const tdb = traceRoostDb
    claudeJoins = new ClaudeJoinRepository(tdb.raw, () => tdb.saveSoon())
  }
  const claudeJoiner = new ClaudeTurnJoiner({ findTranscripts: findClaudeTranscripts, holdMs: joinHoldMsFromEnv(), store: claudeJoins })
  setClaudeTurnJoiner(claudeJoiner)

  // ── Writer + reader + repository ─────────────────────────────────────────────
  if (traceRoostDb) {
    const log = (msg: string) => outputChannel!.appendLine(msg)
    writer = new DatabaseWriter(traceRoostDb.raw, context.globalStorageUri, log)
    const reader = new DatabaseReader(traceRoostDb.raw, context.globalStorageUri)
    repository = new SessionRepository(reader, writer, store, log)
    setPlanUsageService(new PlanUsageService(traceRoostDb.raw, { log }))

    // Run one-time migration before registering the onUpdate subscriber. Only the window that
    // owns the database file can persist it — anywhere else it would mark globalState migrated
    // while the migrated rows stay in an in-memory copy that is never saved.
    if (traceRoostDb.isOwner) await migrateGlobalStateToSqlite(context, writer, log)
    // A rebuilt trace store (traceStore.ts) re-queues its history under the new keys; what was
    // queued or recorded delivered under the old ones goes. Owner only, for the same reason.
    if (traceRoostDb.isOwner && traceRoostDb.rebuiltTraceStore) cloud.dropQueuedTraces()

    // The collector adds a payload's spans one at a time and each addSpan notifies; summarizing
    // the whole window on every one of those was O(n²) per payload. Collect the touched traceIds
    // and summarize once, after the synchronous ingest of the payload finishes.
    const pendingTraceIds = new Set<string>()
    const persistLiveTraces = () => {
      const traceIds = [...pendingTraceIds]
      pendingTraceIds.clear()
      if (!writer || !repository || traceIds.length === 0) return
      const sessions = summarizeTraces(store!.getSpans(), traceIds)
      let wrote = false
      // One card per trace: the requested traces' own, plus any turn a Claude background call in
      // them was folded into (claudeBackgroundCalls.ts), which is saved again with that call.
      const seen = new Set<string>()
      for (const card of sessions) {
        if (seen.has(card.traceId)) continue
        seen.add(card.traceId)
        if (persistLiveCard(card)) wrote = true
      }
      if (!wrote) return
      // After drain, save DB to disk and write the cross-window signal. Coalesced: agents export
      // a payload every few seconds each, and every save rewrites the whole database file.
      void writer.drain().then(() => {
        traceRoostDb?.saveSoon(saved => { if (saved) writeLastWriteSignal(context.globalStorageUri) })
      }).catch(err => outputChannel?.appendLine(`[TraceRoost] writer.drain error: ${err}`))
    }
    // Traces whose key is on hold (keyPending: a Claude transcript join, or a Codex prompt waiting
    // for its turn id) get another pass once the hold runs out, even if no further span arrives.
    const joinRetries = new Set<string>()
    const persistLiveCard = (card: ReturnType<typeof summarizeSpans>['sessions'][number]): boolean => {
      if (!writer || !repository || card.sessionId.startsWith('synth-')) return false
      if (card.keyPending) {
        if (!joinRetries.has(card.traceId)) {
          joinRetries.add(card.traceId)
          setTimeout(() => {
            joinRetries.delete(card.traceId)
            if (pendingTraceIds.size === 0) queueMicrotask(persistLiveTraces)
            pendingTraceIds.add(card.traceId)
          }, claudeJoiner.holdMs + 50)
        }
        return false
      }
      const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ''
      writer.deleteSynthSession(card.traceId)
      writer.enqueue(card, workspace)
      // Cloud: re-forward the session when its rollup content changed (sessionForwarder.ts). A
      // hard no-op unless an org is linked; the network send happens later, on a timer.
      // The repo's instruction-file state rides along with every forwarded session (every host,
      // every source — src/cloud/org/instructionTelemetry.ts's enqueueInstructionStateAfterSession),
      // so the per-OTLP-payload enqueueInstructionTelemetry call that used to sit here — with its
      // listSessions() argument re-summarizing the live window on every payload — is gone.
      forwardChangedSession({ ...card, workspace: card.workspace || workspace })
      return true
    }
    context.subscriptions.push(
      store.onUpdate((traceId) => {
        if (!traceId) return
        if (pendingTraceIds.size === 0) queueMicrotask(persistLiveTraces)
        pendingTraceIds.add(traceId)
      })
    )

  }

  // ── Collector ────────────────────────────────────────────────────────────────
  const traceRoostCfg = vscode.workspace.getConfiguration('traceRoost')
  const port = traceRoostCfg.get<number>('otlpPort', 4318)
  // Agents that still have to be restarted after agent setup changed their settings
  // (src/agentRestart.ts): a banner in the dashboard until each one sends, or the user dismisses it.
  const agentRestart = new AgentRestartTracker(() => DashboardPanel.pushAgentRestart())
  DashboardPanel.agentRestart = agentRestart
  collector = new OtlpCollector(port, store, outputChannel, adapter => agentRestart.noteOtlp(adapter))
  let collectorFailed = false
  // Set only when another TraceRoost-owned process (the standalone/background service, most
  // often) or an unrelated app holds the port — never for the benign case of another VS Code
  // window already running this same extension (owner 'plugin'), which shares one database by
  // design. Surfaced persistently in the dashboard UI via DashboardPanel.collectorConflict,
  // not just as a one-time toast, since the wrong data source can otherwise go unnoticed for a
  // whole session.
  let collectorConflict: { owner: 'standalone' | 'foreign'; port: number; extensionId: string } | undefined
  try {
    await collector.start()
    collector.setIngestionEnabled(traceRoostCfg.get<boolean>('enableOtelIngestion', true))
  } catch (err) {
    collectorFailed = true
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      const owner = await detectPortOwner(port)
      if (owner === 'standalone') {
        collectorConflict = { owner, port, extensionId: context.extension.id }
        outputChannel.appendLine(
          `Not receiving OTel: the background service already holds port ${port}.\n` +
          `  - New traces here come from log files only (no prompt/tool content).\n` +
          `  - Run TraceRoost one way per machine: background service, VS Code extension, or Docker. ` +
          `Recommended: the background service. It starts at login and keeps capturing OTel even when ` +
          `VS Code is closed, so nothing gets missed. Install with \`npx traceroost@latest service install\` ` +
          `(macOS/Linux/Windows all use the same command), or with Homebrew: ` +
          `\`brew install traceroost/tap/traceroost\` then \`traceroost service install\`.\n` +
          `  - The service already holds this port, so: keep it and uninstall this extension ` +
          `(\`code --uninstall-extension ${context.extension.id}\`), then reload. Or, to use VS Code instead, ` +
          `stop the service with \`traceroost service stop\`.`
        )
        // One sentence; the full story is in the log above. The buttons are what this window can
        // do about it — show the service's own dashboard, or say more. Stopping the service is a
        // terminal command (`traceroost service stop`), named in the log.
        const OPEN_SERVICE = 'Open Service Dashboard'
        void vscode.window.showErrorMessage(
          `TraceRoost: the background service already receives OTel on port ${port}, so this window won't get live traces. Use the service's dashboard, or stop the service and reload.`,
          OPEN_SERVICE, SHOW_LOG_BUTTON,
        ).then(choice => {
          if (choice === OPEN_SERVICE) void openServiceDashboard(port)
          else if (choice === SHOW_LOG_BUTTON) showLog()
        })
      } else if (owner === 'foreign') {
        collectorConflict = { owner, port, extensionId: context.extension.id }
        outputChannel.appendLine(`Port ${port} is in use by an unknown process; change traceRoost.otlpPort`)
        const CHANGE_PORT = 'Change Port'
        void vscode.window.showErrorMessage(
          `TraceRoost: port ${port} is in use by another application, so no live traces can arrive. Pick a free port for traceRoost.otlpPort and reload.`,
          CHANGE_PORT, SHOW_LOG_BUTTON,
        ).then(choice => {
          if (choice === CHANGE_PORT) void vscode.commands.executeCommand('workbench.action.openSettings', 'traceRoost.otlpPort')
          else if (choice === SHOW_LOG_BUTTON) showLog()
        })
      }
    } else {
      outputChannel.appendLine(`Failed to start OTLP collector on port ${port}: ${err}`)
    }
    collector = undefined
  }
  DashboardPanel.collectorConflict = collectorConflict

  // ── Auto-configure agents ────────────────────────────────────────────────────
  // Only with the user's yes (src/agentSetupConsent.ts): asked once, remembered in
  // ~/.traceroost/config.json, shared with the background service.
  const log = (line: string) => outputChannel?.appendLine(line)
  // The background service always wins (src/serviceOwnership.ts): while a standalone TraceRoost
  // server runs, this window never writes agent settings. Re-checked on every command, since the
  // service can start or stop while the window is open.
  const agentSetupOwner = (): Promise<AgentSetupOwner> => detectAgentSetupOwner(port, collectorConflict?.owner)
  /** When the service couldn't do it for us (stopped meanwhile, or a version without the action):
   *  say that it manages agent setup, and offer its dashboard. */
  const serviceManagesAgentSetup = (otlpPort: number): void => {
    const OPEN_SERVICE = 'Open Service Dashboard'
    void vscode.window.showInformationMessage(
      "TraceRoost: the background service manages agent setup on this computer. Use Set up agents or Remove agent setup in its dashboard's ⚙ Settings panel.",
      OPEN_SERVICE,
    ).then(choice => { if (choice === OPEN_SERVICE) void openServiceDashboard(otlpPort) })
  }
  /** Sets every agent up for this port and says what changed. `mode` (src/autoConfigNode.ts):
   *  'full' for a yes given now, 'maintain' on a later activation, which only keeps TraceRoost's
   *  endpoint current. `fromCommand` is the Set Up Agents command: it also reports when nothing
   *  needed changing, so running it is never silent. */
  const runAgentSetup = async (mode: SetupMode, fromCommand = false): Promise<void> => {
    const [copilotResult, claudeResult, codexResult] = await Promise.all([
      autoConfigureCopilot(port, mode),
      autoConfigureClaudeCode(port, mode),
      autoConfigureCodex(port, mode),
    ])
    agentRestart.noteSetup(port, { copilot: copilotResult, claudeCode: claudeResult, codex: codexResult })

    // A failed auto-config points at the complete manual settings (Help → Setup) instead of a
    // partial snippet — each agent needs several keys (Claude Code: eight env vars; Codex: both
    // exporters with protocol = "json"), which don't fit in a toast.
    const files = agentConfigFiles()
    const outcomes: Array<[string, ConfigResult, string]> = [
      ['Copilot', copilotResult, files.copilot.label],
      ['Claude Code', claudeResult, files.claude.label],
      ['Codex', codexResult, files.codex.label],
    ]
    let failed = 0
    for (const [agent, result, file] of outcomes) {
      if (!result.error) continue
      failed++
      log(`Auto-configure ${agent} failed: ${result.error}`)
      void vscode.window.showWarningMessage(
        `TraceRoost: Could not set up ${agent} in ${file}. Help → Setup lists every setting to add by hand.`,
        SETUP_HELP_BUTTON, SHOW_LOG_BUTTON,
      ).then(choice => {
        if (choice === SETUP_HELP_BUTTON) openSetupHelp()
        else if (choice === SHOW_LOG_BUTTON) showLog()
      })
    }

    // A file left alone on purpose (it exports to the user's own collector) — log why.
    const leftAlone: string[] = []
    for (const [agent, result] of outcomes) {
      if (!result.warning) continue
      leftAlone.push(agent)
      log(`Auto-configure: ${result.warning}`)
    }

    const configuredAgents: string[] = []
    if (copilotResult.changed) configuredAgents.push('Copilot')
    if (claudeResult.changed) configuredAgents.push('Claude Code')
    if (codexResult.changed) configuredAgents.push('Codex')
    if (configuredAgents.length > 0) log(`Auto-configured OTel telemetry for: ${configuredAgents.join(', ')}`)
    // The command is never silent, and never claims "already set up" for an agent it left alone:
    // that agent's traces go to the user's own collector, not here.
    const leftAloneNote = fromCommand ? leftAloneMessage(leftAlone, port) : undefined
    if (leftAloneNote) {
      void vscode.window.showWarningMessage(leftAloneNote, SHOW_LOG_BUTTON).then(choice => {
        if (choice === SHOW_LOG_BUTTON) showLog()
      })
    }
    if (fromCommand && configuredAgents.length === 0 && failed === 0) {
      if (!leftAloneNote) void vscode.window.showInformationMessage(`TraceRoost: your agents are already set up to send traces to port ${port}. Nothing needed changing.`)
      return
    }
    void notifySetupRequired(context, copilotResult.changed, claudeResult.changed, codexResult.changed)
  }

  /** The VS Code activation question (asked when there's no stored answer yet). "Not now", or
   *  closing the notification, records nothing, so it is asked again next time; only "Don't set
   *  up" records the no — and then says what skipping costs. */
  const askAgentSetup = async (): Promise<void> => {
    const choice = await vscode.window.showInformationMessage(
      `TraceRoost: ${AGENT_SETUP_QUESTION} ${AGENT_SETUP_EXPLANATION}`,
      AGENT_SETUP_YES, AGENT_SETUP_NOT_NOW, AGENT_SETUP_DONT,
    )
    if (choice === AGENT_SETUP_YES) {
      writeAgentSetupAnswer('yes')
      await runAgentSetup('full')
    } else if (choice === AGENT_SETUP_DONT) {
      writeAgentSetupAnswer('no')
      void vscode.window.showInformationMessage(`TraceRoost: ${AGENT_SETUP_DECLINED}`)
    }
  }

  // The way back in after "Don't set up", and a manual re-apply after a yes. Running the command is
  // itself the yes — like the dashboard's Settings button (src/agentSetupConsent.ts). Only someone
  // who hasn't answered yet is shown what setup does first. It ignores traceRoost.autoConfigureAgents,
  // which governs only what happens on activation.
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.setUpAgents', async () => {
      if (readAgentSetupAnswer() === undefined) {
        const choice = await vscode.window.showInformationMessage(
          AGENT_SETUP_QUESTION, { modal: true, detail: AGENT_SETUP_EXPLANATION }, AGENT_SETUP_YES,
        )
        if (choice !== AGENT_SETUP_YES) return
      }
      // The background service always wins (src/serviceOwnership.ts): it sets the agents up for
      // the port it receives on, and this window writes nothing.
      const owner = await agentSetupOwner()
      if (owner.owner === 'service') {
        const reply = await postServiceAction(owner.otlpPort, { type: 'reconfigureOtel' })
        const results = reply && !reply.error ? reply as Partial<Record<'claudeCode' | 'codex' | 'copilot', ConfigResult>> : undefined
        if (!results) { serviceManagesAgentSetup(owner.otlpPort); return }
        const changed = ([['claudeCode', 'Claude Code'], ['codex', 'Codex'], ['copilot', 'Copilot']] as const)
          .filter(([k]) => results[k]?.changed).map(([, label]) => label)
        const failed = ([['claudeCode', 'Claude Code'], ['codex', 'Codex'], ['copilot', 'Copilot']] as const)
          .filter(([k]) => results[k]?.error).map(([, label]) => label)
        for (const [k, r] of Object.entries(results)) if (r?.error) log(`Set up agents (background service): ${k} failed: ${r.error}`)
        void vscode.window.showInformationMessage(
          (changed.length > 0
            ? `TraceRoost: the background service set up ${changed.join(', ')} to send traces to port ${owner.otlpPort}. Restart ${changed.length === 1 ? 'it' : 'them'} to start tracing.`
            : `TraceRoost: your agents are already set up to send traces to the background service (port ${owner.otlpPort}).`) +
          (failed.length > 0 ? ` Could not set up ${failed.join(', ')}. Show Log has the details.` : ''),
          // Copilot picks its settings up on a window reload, which this window can do for the user.
          ...(results.copilot?.changed ? [RELOAD_VSCODE_BUTTON] : []),
          ...(failed.length > 0 ? [SHOW_LOG_BUTTON] : []),
        ).then(c => {
          if (c === SHOW_LOG_BUTTON) showLog()
          else if (c === RELOAD_VSCODE_BUTTON) void vscode.commands.executeCommand('workbench.action.reloadWindow')
        })
        return
      }
      writeAgentSetupAnswer('yes')
      await runAgentSetup('full', true)
    }),
  )

  /** Remove agent setup (src/agentSetupRemoval.ts): lists what it would take out, asks, then
   *  strips exactly that and records the answer as no. Returns what it says it did, or undefined
   *  when the user backed out. Copilot in this editor goes through the settings API, like its
   *  setup; every other VS Code-family editor's settings file is edited directly. */
  const runAgentRemoval = async (): Promise<string | undefined> => {
    // This editor's default-profile settings.json (…/User/globalStorage/<extension> → …/User:
    // extensions get the default profile's global storage whatever profile is active). The settings
    // API covers it only while that profile is the active one, and VS Code has no API that names
    // the active profile or its settings file — so instead of guessing at User/profiles/<id>, it is
    // left to the settings API only when the API evidently reads it: the Copilot values the API
    // sees at user level are the ones in the file. Under another profile (values differ), the
    // file is edited directly like any other editor's, so keys the background service wrote there
    // still go. A real run edits it anyway when the API pass left TraceRoost's keys in it (equal
    // values by coincidence); it then shows up as changed.
    const ownSettings = path.join(path.dirname(path.dirname(context.globalStorageUri.fsPath)), 'settings.json')
    const apiCoversOwnSettings = async (): Promise<boolean> => {
      const api = copilotUserSettings()
      const file = await readCopilotFileSettings(ownSettings)
      return api !== undefined && file !== undefined && isDeepStrictEqual(api, file)
    }
    const owner = await agentSetupOwner()
    // With the background service running, it removes (and records the no) — this window
    // writes nothing (src/serviceOwnership.ts).
    const run = owner.owner === 'service'
      ? async (dryRun: boolean): Promise<AgentRemoval[] | undefined> => {
        const reply = await postServiceAction(owner.otlpPort, { type: 'removeAgentSetup', dryRun })
        return reply && !reply.error && Array.isArray(reply.results) ? reply.results as AgentRemoval[] : undefined
      }
      : async (dryRun: boolean): Promise<AgentRemoval[] | undefined> => {
        const covered = await apiCoversOwnSettings()
        const copilot = await removeCopilotSetup({ dryRun, port })
        const files = (await removeAgentSetupFiles({ dryRun, port }))
          .filter(r => r.file !== ownSettings || !covered || (!dryRun && r.changed))
        return [{ agent: 'Copilot', file: agentConfigFiles().copilot.label, ...copilot }, ...files]
      }
    const previewResults = await run(true)
    if (!previewResults) { if (owner.owner === 'service') serviceManagesAgentSetup(owner.otlpPort); return undefined }
    const preview = changedFiles(previewResults)
    const REMOVE = 'Remove Agent Setup'
    const choice = await vscode.window.showWarningMessage('Remove agent setup?', {
      modal: true,
      detail: (preview.length > 0
        ? `TraceRoost will take out the settings it added in:\n${preview.map(f => `• ${f}`).join('\n')}\n\n` +
          'Everything else in those files stays, and so does any setting that sends to a different collector. '
        : 'No TraceRoost agent settings were found. ') +
        "TraceRoost won't set up your agents again unless you choose Set up agents.",
    }, REMOVE)
    if (choice !== REMOVE) return undefined
    const results = await run(false)
    if (!results) { if (owner.owner === 'service') serviceManagesAgentSetup(owner.otlpPort); return undefined }
    if (owner.owner === 'extension') writeAgentSetupAnswer('no')
    // Nothing left to restart for: the removal summary says what to restart instead.
    agentRestart.dismiss()
    for (const r of results) {
      if (r.changed) log(`Remove agent setup${owner.owner === 'service' ? ' (background service)' : ''}: ${r.agent}: removed TraceRoost's settings from ${r.file}`)
      if (r.warning) log(`Remove agent setup: ${r.warning}`)
      if (r.error) log(`Remove agent setup: ${r.agent} failed: ${r.error}`)
    }
    const summary = describeRemoval(results)
    const shown = results.some(r => r.error)
      ? vscode.window.showWarningMessage(`TraceRoost: ${summary}`, SHOW_LOG_BUTTON)
      : vscode.window.showInformationMessage(`TraceRoost: ${summary}`, SHOW_LOG_BUTTON)
    void shown.then(c => { if (c === SHOW_LOG_BUTTON) showLog() })
    return summary
  }
  DashboardPanel.removeAgentSetup = runAgentRemoval
  DashboardPanel.setUpAgentsElsewhere = async () => {
    const owner = await agentSetupOwner()
    if (owner.owner === 'extension') return undefined
    const reply = await postServiceAction(owner.otlpPort, { type: 'reconfigureOtel' })
    if (reply) return reply
    serviceManagesAgentSetup(owner.otlpPort)
    return { error: "The background service manages agent setup. Use Set up agents in its dashboard." }
  }

  // The undo of Set Up Agents: takes out only what TraceRoost added, and stops it setting agents
  // up again. Like Set Up Agents, it ignores traceRoost.autoConfigureAgents.
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.removeAgentSetup', async () => { await runAgentRemoval() }),
  )

  const activationOwner = traceRoostCfg.get<boolean>('autoConfigureAgents', true) ? await agentSetupOwner() : undefined
  if (activationOwner?.owner === 'service') {
    // Not even the question: the service asks in its own terminal or dashboard.
    log(`Agent setup: the TraceRoost background service receives OTel on port ${activationOwner.otlpPort} and manages agent setup, so this window leaves agent settings alone.`)
  } else if (activationOwner) {
    const answer = readAgentSetupAnswer()
    if (answer === 'yes') {
      // Keeps the port current; never re-adds a setting the user removed.
      await runAgentSetup('maintain')
    } else if (answer === undefined) {
      // Not awaited: activation carries on while the question waits.
      void askAgentSetup()
    }
  }

  // ── Panels ───────────────────────────────────────────────────────────────────
  // Adapter health (Settings → Agents) as the owning window last saved it, beside the log file
  // state: a file restored as already read keeps its counts, and a viewer window has a table too.
  restoreAdapterHealth(adapterHealth(), context.globalStorageUri.fsPath)
  const repo = repository ?? fallbackRepository(store)
  const provider = new SidebarPanel(repo, context.extensionUri)

  // ── Owner pipeline ───────────────────────────────────────────────────────────
  // Everything that writes the shared database or forwards from it — retention, live trace
  // reconciliation and its background git watcher, log ingestion and its 30 s scan, and every
  // cloud enqueue — runs only in the window that owns the database file (ownerGate.ts explains
  // why). Other windows are viewers (the poll further down) and start this the moment they take
  // ownership over from a window that closed. Idempotent: started at most once per window.
  let ownerPipelineStarted = false
  let logReader: LogReader | undefined
  let startBatchedLoad: ((onAllDone?: (ok: boolean) => void) => void) | undefined
  // The trace manifest's readiness gate (src/historyReadiness.ts): opened only once a load
  // completed and was written, for the store as it is now; a failed load is retried with backoff.
  let afterHistoryLoad: (() => void) | undefined
  const historyReadiness = new HistoryReadiness({
    log: (m) => outputChannel?.appendLine(m),
    run: () => new Promise((resolve, reject) => {
      if (!startBatchedLoad) { resolve('done'); return }
      startBatchedLoad(ok => {
        const after = afterHistoryLoad
        afterHistoryLoad = undefined
        after?.()
        if (!ok) { reject(new Error('could not list the local trace logs')); return }
        if (!writer) { resolve('done'); return }
        writer.drain().then(() => resolve('done'), reject)
      })
    }),
  })
  context.subscriptions.push({ dispose: () => historyReadiness.dispose() })
  const startOwnerPipeline = () => {
    if (ownerPipelineStarted || !traceRoostDb || !writer) return
    ownerPipelineStarted = true
    const log = (msg: string) => outputChannel!.appendLine(msg)

    // Initial retention run. Its session deletes run synchronously inside this call; only the
    // orphaned-blob sweep (a full timeline scan) is left to finish afterwards.
    const retentionDays = vscode.workspace.getConfiguration('traceRoost').get<number>('sessionRetentionDays', 90)
    void runRetention(traceRoostDb.raw, retentionDays, traceRoostDb.blobsDir, log)
    getPlanUsageService()?.runRetention(retentionDays)
    claudeJoins?.prune(Date.now() - retentionDays * 86_400_000)

    // Periodic retention: once per 24 hours while the extension is active.
    const retentionTimer = setInterval(() => {
      const days = vscode.workspace.getConfiguration('traceRoost').get<number>('sessionRetentionDays', 90)
      void runRetention(traceRoostDb!.raw, days, traceRoostDb!.blobsDir, log)
      getPlanUsageService()?.runRetention(days)
      claudeJoins?.prune(Date.now() - days * 86_400_000)
    }, 24 * 60 * 60 * 1000)
    context.subscriptions.push({ dispose: () => clearInterval(retentionTimer) })

    // ── Live trace reconciliation ──
    // One instance for the whole extension-host lifetime, independent of whether a Traces panel is
    // open — see reconciliationService.ts and backgroundWatcher.ts. In a viewer window both stay
    // undefined and DashboardPanel falls back to its uncached per-request path.
    reconciliationService = new ReconciliationService(traceRoostDb.raw)
    // A revision change detected in the background (a commit, merge, edit, etc. while nothing was
    // watching) must reach the forwarding queue, not just the UI — otherwise a corrected outcome
    // sits correct locally but stale in Cloud until something else happens to re-enqueue this
    // session. See enqueueSession.ts's `revision` param and queue.ts's replace-on-newer-revision.
    //
    // Changes arrive one reconciled session at a time — thousands of them from the startup pass over
    // a long history, where every session's first check counts as a change. Each used to list every
    // stored session to find its card (hundreds of ms apiece); they're now collected briefly and
    // looked up against one listing per burst, and skipped outright when no org is linked
    // (maybeEnqueueSession is a no-op then).
    const pendingRevisions = new Map<string, number>()
    let revisionFlushTimer: ReturnType<typeof setTimeout> | undefined
    const flushRevisions = () => {
      revisionFlushTimer = undefined
      const batch = [...pendingRevisions]
      pendingRevisions.clear()
      const cards = new Map<string, ReturnType<typeof repo.listSessions>[number]>()
      for (const s of repo.listSessions()) if (!cards.has(s.sessionId)) cards.set(s.sessionId, s)
      for (const [sessionId, revision] of batch) {
        const card = cards.get(sessionId)
        if (!card) continue
        void cloud.enqueueSession(card, m => outputChannel?.appendLine(m), revision)
          .then(res => { if (res.enqueued) forwardScheduler?.drainSoon() })
      }
    }
    const unsubscribeForwarding = reconciliationService.subscribe((r) => {
      if (!r.changed || r.revision === null || !cloud.isLinked()) return
      pendingRevisions.set(r.sessionId, Math.max(r.revision, pendingRevisions.get(r.sessionId) ?? 0))
      revisionFlushTimer ??= setTimeout(flushRevisions, REVISION_FORWARD_BATCH_MS)
    })
    backgroundWatcher = startBackgroundReconciliation({
      service: reconciliationService,
      listSessions: () => repo.listSessions({ limit: Infinity }).map(s => ({
        sessionId: s.sessionId,
        workspace: s.workspace,
        filesChanged: s.filesChanged,
        endTime: s.startTime && s.durationMs && !Number.isNaN(Date.parse(s.startTime)) ? new Date(Date.parse(s.startTime) + s.durationMs).toISOString() : s.startTime,
      })),
      log: (msg) => outputChannel!.appendLine(msg),
    })
    context.subscriptions.push({ dispose: () => { unsubscribeForwarding(); if (revisionFlushTimer) clearTimeout(revisionFlushTimer); backgroundWatcher?.dispose(); reconciliationService?.dispose(); contentChangeDebouncer.dispose() } })

    // ── Log ingestion ──
    const enableLogIngestion = vscode.workspace.getConfiguration('traceRoost').get<boolean>('enableLogIngestion', true)
    if (enableLogIngestion) {
      const health = adapterHealth()
      logReader = new LogReader({ log: (msg) => outputChannel!.appendLine(msg), sqlFactory: traceRoostDb?.sqlFactory, observe: (f, o, mtimeMs) => health.observeFile(f, o, mtimeMs) })
      // Also re-derives what a parser change needs re-read (see LOG_FILE_STATE_VERSION) — e.g.
      // every file once, into a store rebuilt for stable trace identity.
      restoreLogFileState(logReader, context.globalStorageUri.fsPath,
        vscode.workspace.getConfiguration('traceRoost').get<number>('sessionRetentionDays', 90))
      const lr = logReader  // non-null alias for use inside closures
      // Only once the parsed sessions are actually on disk: a read-only window (see TraceRoostDb)
      // recording files as processed would make the owning window skip them on its next activation.
      // (This whole pipeline is owner-only; the check stays as the last line of defence.)
      const persistFileState = () => {
        if (!traceRoostDb?.isOwner) return
        writeLogFileState(context.globalStorageUri.fsPath, lr.exportFileState())
        persistAdapterHealth(health, context.globalStorageUri.fsPath)
      }
      const fallbackWorkspace = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ''
      // Keys a re-read log file no longer produces (LogReader.takeRetiredKeys) leave the database —
      // and so the count and the trace manifest, which retires them in the cloud. Applied once the
      // writes queued alongside them are on disk.
      const retireLogKeys = (keys: string[]) => {
        if (keys.length === 0) return
        const removed = writer!.deleteLogSessions(keys)
        if (removed.length > 0) outputChannel!.appendLine(`[TraceRoost] Removed ${removed.length} trace(s) their log files no longer contain`)
      }

      // Periodic incremental scan: only picks up files that have changed since last run.
      // Every 30 s. Parses changed files in small batches across event-loop turns rather than one
      // synchronous lr.scan() over every log directory, so a large or fast-growing transcript
      // doesn't stall the extension host; LogReader itself reads only the bytes appended since the
      // last scan (see _readNewLines). A tick that fires while the previous scan is still in
      // progress is skipped.
      let logScanInFlight = false
      const LOG_SCAN_BATCH = 10
      // Claude Code caches its plan-usage reading in ~/.claude.json; a new fetch there is a new
      // reading even when no session log changed.
      const pollClaudePlanUsage = () => {
        if (!traceRoostDb?.isOwner || !getPlanUsageService()?.pollClaudeCache()) return
        traceRoostDb.saveSoon()
        provider.refresh()
        DashboardPanel.refreshSoon()
      }
      const runLogScan = runLogScanFn = () => {
        pollClaudePlanUsage()
        if (logScanInFlight) return
        let files: ReturnType<typeof lr.collectFileMeta>
        let results: ReturnType<typeof lr.scan>
        try {
          // OpenCode is one DB holding many sessions — scanned whole, as in the initial load.
          files = lr.collectFileMeta().filter(f => f.agentKey !== 'opencode')
          results = lr.scanOpenCode()
        } catch (err) {
          outputChannel!.appendLine(`[TraceRoost] Log ingestion collect error: ${err}`)
          return
        }
        logScanInFlight = true
        const step = (idx: number) => {
          for (let i = idx; i < Math.min(idx + LOG_SCAN_BATCH, files.length); i++) {
            try { results.push(...lr.parseFile(files[i].filePath, files[i].agentKey)) } catch { /* skip bad file */ }
          }
          const next = idx + LOG_SCAN_BATCH
          if (next < files.length) { setTimeout(() => step(next), 0); return }
          logScanInFlight = false
          writeScanResults(results)
        }
        step(0)
      }
      const writeScanResults = (results: ReturnType<typeof lr.scan>) => {
        const retired = lr.takeRetiredKeys()
        if (results.length === 0 && retired.length === 0) return
        getPlanUsageService()?.ingest(results)
        const ws = fallbackWorkspace()
        for (const { card, workspace } of results) {
          card.loopSignals = detectLoopSignals(card)
          card.oneShotStats = computeOneShotStats(card)
          writer!.enqueue(card, workspace || ws)
          // Cloud: scan() returns only sessions whose log file changed, so forward each (the content
          // gate skips one whose rollup didn't actually change). Without this, a log-only session —
          // a Q&A turn, a non-git directory — and every later change to one already delivered
          // reached the cloud only on the next activation's load, and meanwhile held its day's trace
          // manifest at missing_keys. The standalone server's runLogScan does the same.
          forwardChangedSession({ ...card, workspace: workspace || ws })
        }
        void writer!.drain().then(() => {
          retireLogKeys(retired)
          provider.refresh()
          DashboardPanel.currentPanel?.update()
          traceRoostDb?.saveSoon(saved => {
            if (saved) writeLastWriteSignal(context.globalStorageUri)
            persistFileState()
          })
        }).catch(err => outputChannel!.appendLine(`[TraceRoost] Log ingestion drain error: ${err}`))
      }

      // Initial load: collect file metadata sorted newest-first, then process in two
      // priority groups so the extension host stays responsive throughout.
      //
      // Fast group  (.jsonl and other small files): batch=10, no artificial delay.
      // Slow group  (copilot_vscode_json — legacy .json snapshots that average 1.8 MB):
      //             batch=2 with a 50 ms gap between batches.  This keeps each event-loop
      //             tick under ~100 ms so VS Code can process incoming messages.
      //
      // Both groups use setTimeout(fn, 0) rather than setImmediate so the host can
      // drain its own message queue between batches.
      startBatchedLoad = (onAllDone?: (ok: boolean) => void) => {
        let allFiles: ReturnType<typeof lr.collectFileMeta>
        try {
          allFiles = lr.collectFileMeta()
        } catch (err) {
          // Not "no history" — the caller keeps the store not-ready and retries (markReadyAfterLoad).
          outputChannel!.appendLine(`[TraceRoost] Log ingestion collect error: ${err}`)
          onAllDone?.(false)
          return
        }
        if (allFiles.length === 0) { onAllDone?.(true); return }

        const countByKey = new Map<string, number>()

        const processGroup = (
          files: typeof allFiles,
          batchSize: number,
          delayMs: number,
          onDone: () => void,
        ) => {
          const step = (idx: number) => {
            const ws = fallbackWorkspace()
            let written = 0
            for (let i = idx; i < Math.min(idx + batchSize, files.length); i++) {
              progress.done++
              try {
                // One result per turn of the file whose card changed (one turn = one trace — see
                // LogReader.parseFile).
                const results = lr.parseFile(files[i].filePath, files[i].agentKey)
                getPlanUsageService()?.ingest(results)
                for (const result of results) {
                  result.card.loopSignals = detectLoopSignals(result.card)
                  result.card.oneShotStats = computeOneShotStats(result.card)
                  writer!.enqueue(result.card, result.workspace || ws)
                  const dk = files[i].agentKey === 'copilot_vscode_json' ? 'copilot_vscode' : files[i].agentKey
                  countByKey.set(dk, (countByKey.get(dk) ?? 0) + 1)
                  written++
                  // Cloud: enqueue this session for forwarding. Hard no-op unless an org is
                  // linked. Has to happen in this one-time historical load, not only wherever
                  // a live session close triggers it — lr.parseFile() above records this
                  // file's mtime/size into the same LogReader's fileState that a later
                  // incremental scan checks for "has this changed", so a historical file read
                  // here first makes it permanently invisible to that scan as "new" (see the
                  // matching fix and its longer note in standalone/server.ts).
                  void cloud.enqueueSession(
                    { ...result.card, workspace: result.workspace || ws },
                    m => outputChannel?.appendLine(m),
                  )
                }
              } catch { /* skip bad file */ }
            }
            const retired = lr.takeRetiredKeys()
            if (written > 0 || retired.length > 0) {
              void writer!.drain().then(() => {
                retireLogKeys(retired)
                // Coalesced — this runs every 10 files of the initial load, and each save rewrites
                // the whole database file.
                traceRoostDb?.saveSoon()
                provider.refresh()
                DashboardPanel.refreshSoon()
              }).catch(err => outputChannel!.appendLine(`[TraceRoost] Log ingestion drain error: ${err}`))
            }
            DashboardPanel.setLogIngestProgress(progress)
            const next = idx + batchSize
            if (next < files.length) {
              setTimeout(() => step(next), delayMs)
            } else {
              onDone()
            }
          }
          if (files.length > 0) setTimeout(() => step(0), delayMs)
          else onDone()
        }

        // OpenCode: DB file returns multiple sessions — process separately before batched files.
        const ocResults = lr.scanOpenCode()
        if (ocResults.length > 0) {
          const ws = fallbackWorkspace()
          for (const { card, workspace } of ocResults) {
            card.loopSignals = detectLoopSignals(card)
            card.oneShotStats = computeOneShotStats(card)
            writer!.enqueue(card, workspace || ws)
            void cloud.enqueueSession(
              { ...card, workspace: workspace || ws },
              m => outputChannel?.appendLine(m),
            )
          }
          countByKey.set('opencode', (countByKey.get('opencode') ?? 0) + ocResults.length)
        }

        const fastFiles = allFiles.filter(f => f.agentKey !== 'copilot_vscode_json' && f.agentKey !== 'opencode')
        const slowFiles = allFiles.filter(f => f.agentKey === 'copilot_vscode_json')
        // Drives the dashboard's progress banner (see DashboardPanel.setLogIngestProgress).
        const progress = { done: 0, total: fastFiles.length + slowFiles.length }
        DashboardPanel.setLogIngestProgress(progress)

        // Saves are coalesced (saveSoon), so the cross-window signal and the processed-files record
        // wait for the save that actually covers everything enqueued so far.
        const afterSaved = (after: (saved: boolean) => void) => {
          void writer!.drain().then(() => traceRoostDb!.saveSoon(after))
            .catch(err => outputChannel!.appendLine(`[TraceRoost] Log ingestion drain error: ${err}`))
        }

        processGroup(fastFiles, 10, 0, () => {
          afterSaved(saved => { if (saved) writeLastWriteSignal(context.globalStorageUri) })
          // Slow-pass: legacy .json snapshots loaded at low priority after fast pass completes.
          processGroup(slowFiles, 2, 50, () => {
            DashboardPanel.setLogIngestProgress(null)
            afterSaved(saved => {
              if (saved) writeLastWriteSignal(context.globalStorageUri)
              persistFileState()
            })
            DashboardPanel.refreshSoon()
            const total = [...countByKey.values()].reduce((s, n) => s + n, 0)
            if (total > 0) {
              const breakdown = [...countByKey.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([k, n]) => `${agentKeyLabel(k)}: ${n}`)
                .join(', ')
              outputChannel!.appendLine(`[TraceRoost] Loaded ${total} sessions from local logs (${breakdown})`)
            }
            onAllDone?.(true)
          })
        })
      }

      // Defer off the activation stack so activation itself completes instantly.
      setImmediate(() => {
        void historyReadiness.load()
        pollClaudePlanUsage()
      })
      logReaderTimer = setInterval(runLogScan, 30_000)
      context.subscriptions.push({ dispose: () => clearInterval(logReaderTimer) })
      outputChannel!.appendLine('TraceRoost: log ingestion enabled; scanning local trace logs')
    }

    if (!logReader) historyReadiness.markReady() // nothing to load from logs
  }

  const pipeline = decidePipeline({
    hasDb: !!traceRoostDb,
    isOwner: !!traceRoostDb?.isOwner,
    loadError: !!traceRoostDb?.loadError,
  })
  if (pipeline.runPipeline) startOwnerPipeline()
  else if (pipeline.viewer) outputChannel.appendLine('TraceRoost: viewing the database owned by another window. Log ingestion, reconciliation and forwarding run there.')

  // The OTLP port is held by the window whose collector started first, owner or not. When this
  // window takes the database over from a closed owner that also held the port, it is free now.
  const retryCollector = async () => {
    if (collector || !collectorFailed || collectorConflict || !store) return
    const retry = new OtlpCollector(port, store, outputChannel!, adapter => agentRestart.noteOtlp(adapter))
    try {
      await retry.start()
      retry.setIngestionEnabled(vscode.workspace.getConfiguration('traceRoost').get<boolean>('enableOtelIngestion', true))
      collector = retry
      collectorFailed = false
      outputChannel!.appendLine(`TraceRoost: OTLP collector now listening on port ${port}`)
      updateStatusBar()
    } catch (err) {
      outputChannel!.appendLine(`TraceRoost: port ${port} is still in use; this window keeps reading the shared database without its own collector (${err})`)
    }
  }

  if (collectorFailed || pipeline.viewer) {
    // Viewer window: poll the last-write signal and refresh from a DB snapshot when it changes —
    // and, on every tick, see whether the owning window has gone so this one can take over.
    const liveRepository = repository
    let lastKnownWriteMs = readLastWriteMs(context.globalStorageUri)
    const pollTimer = setInterval(() => {
      // tryTakeOver() is also true when a save() already acquired the lock in passing (TraceRoostDb
      // tries on every save), so the pipeline starts whichever way ownership arrived.
      if (traceRoostDb && !ownerPipelineStarted && traceRoostDb.tryTakeOver()) {
        outputChannel!.appendLine('TraceRoost: the window that owned the database has closed. This window owns it now and takes over log ingestion, reconciliation and forwarding.')
        // Back to the repository on the live copy (reloaded from disk by the takeover); a snapshot
        // reader from an earlier tick would never see this window's own writes.
        if (liveRepository) {
          repository = liveRepository
          provider.setRepository(repository)
          DashboardPanel.setRepository(repository)
        }
        startOwnerPipeline()
        void retryCollector()
        provider.refresh()
        return
      }
      // The owner reads its own writes through the live repository; nothing to refresh from disk.
      if (traceRoostDb?.isOwner) return
      const latest = readLastWriteMs(context.globalStorageUri)
      if (latest > lastKnownWriteMs) {
        lastKnownWriteMs = latest
        // Re-open a fresh snapshot of the DB written by the collector window.
        const snapshotReader = openReadonlySnapshot(
          context.globalStorageUri.fsPath,
          context.globalStorageUri,
          context.extensionUri.fsPath,
          traceRoostDb?.sqlFactory,
          (msg) => outputChannel!.appendLine(msg),
        )
        if (snapshotReader && store) {
          const snapshotWriter = writer ?? new DatabaseWriter(traceRoostDb!.raw, context.globalStorageUri, () => {})
          repository = new SessionRepository(snapshotReader, snapshotWriter, store, (msg) => outputChannel!.appendLine(msg))
          provider.setRepository(repository)
          DashboardPanel.setRepository(repository)
          provider.refresh()
        }
      }
    }, 3000)
    context.subscriptions.push({ dispose: () => clearInterval(pollTimer) })
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('traceRoost.dashboard', provider)
  )

  // ── Commands ─────────────────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.showStorageStats', () => {
      if (!traceRoostDb || !repository) {
        vscode.window.showInformationMessage('TraceRoost: database not available')
        return
      }
      const dbPath = path.join(context.globalStorageUri.fsPath, 'traceroost.db')
      const { dbBytes, blobBytes, blobCount } = repository.getStorageStats(dbPath, traceRoostDb.blobsDir)
      const lifetime = repository.queryLifetimeStats()
      const toMb = (b: number) => (b / 1_048_576).toFixed(1)
      const dateRange = lifetime.totalSessions > 0
        ? `${new Date(lifetime.oldestSessionMs).toISOString().slice(0, 10)} → ${new Date(lifetime.newestSessionMs).toISOString().slice(0, 10)}`
        : 'no traces'
      const retentionDays = vscode.workspace.getConfiguration('traceRoost').get<number>('sessionRetentionDays', 90)
      const msg = [
        `Database:  ${toMb(dbBytes)} MB  (${lifetime.totalSessions} traces, ${dateRange})`,
        `Blobs:     ${toMb(blobBytes)} MB  (${blobCount} files)`,
        `Total:     ${toMb(dbBytes + blobBytes)} MB`,
        `Retention: ${retentionDays} days`,
      ].join('\n')
      outputChannel!.appendLine('\nTraceRoost storage stats:\n' + msg)
      outputChannel!.show(true)
      vscode.window.showInformationMessage(`TraceRoost storage: ${toMb(dbBytes + blobBytes)} MB total. See Output panel for details.`)
    })
  )

  const instructionRepo = traceRoostDb ? new InstructionRepository(traceRoostDb.raw) : undefined

  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.openDashboard', () => {
      vscode.commands.executeCommand('workbench.view.extension.traceroost')
      DashboardPanel.show(context, repo, provider, instructionRepo, traceRoostDb?.raw, reconciliationService)
    })
  )
  // Export and Import are drawers in the dashboard, not tabs: open the dashboard, then the drawer.
  // Same delay the deep-link handlers use, so a panel opened just now has its webview listening.
  for (const [command, drawer] of [['traceRoost.exportTraces', 'export'], ['traceRoost.importTraces', 'import']] as const) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () => {
        void vscode.commands.executeCommand('traceRoost.openDashboard')
        setTimeout(() => DashboardPanel.switchToTab(drawer), 250)
      })
    )
  }

  // A literal `process.env.TRACEROOST_EDITION` check (esbuild.js defines it) rather than
  // `cloud.edition`, so the core build drops registerOrgCommands and its strings entirely.
  if (process.env.TRACEROOST_EDITION !== 'core') registerOrgCommands(context)
  registerUriHandler(context, repo)

  // Dump Span Attributes is listed in the Command Palette only at debug log level
  // (TRACEROOST_LOG_LEVEL=debug, src/logLevel.ts) or when running from source — package.json's
  // commandPalette `when` reads this key. It stays callable either way (the integration tests).
  void vscode.commands.executeCommand('setContext', 'traceRoost.debugCommands',
    logLevel() === 'debug' || context.extensionMode === vscode.ExtensionMode.Development)
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.dumpSpanAttrs', () => {
      const spans = store!.getSpans()
      outputChannel!.clear()
      outputChannel!.appendLine('=== TraceRoost span attribute dump ===')
      outputChannel!.appendLine(`Total spans in window: ${spans.length}`)
      outputChannel!.appendLine('')

      const names = [...new Set(spans.map(s => s.name))].sort()
      outputChannel!.appendLine(`Span names seen: ${names.join(', ')}`)
      outputChannel!.appendLine('')

      function dumpSpan(span: { name: string; attributes?: Array<{ key: string; value: { stringValue?: string; intValue?: number; doubleValue?: number; boolValue?: boolean } }> }) {
        outputChannel!.appendLine(`[${span.name}]`)
        for (const attr of span.attributes ?? []) {
          const val = attr.value?.stringValue ?? attr.value?.intValue ?? attr.value?.doubleValue ?? attr.value?.boolValue
          if (val === undefined || val === null) { continue }
          const strVal = String(val)
          outputChannel!.appendLine(`  ${attr.key} = ${strVal.length > 300 ? strVal.slice(0, 300) + '…' : strVal}`)
        }
        outputChannel!.appendLine('')
      }

      const codexByType = new Map<string, typeof spans[0]>()
      for (const s of spans) {
        if (s.name.startsWith('codex.') && !codexByType.has(s.name)) codexByType.set(s.name, s)
      }
      outputChannel!.appendLine('--- Codex span types (one example each) ---')
      for (const s of codexByType.values()) dumpSpan(s)

      const claudeSpans = spans.filter(s =>
        s.name === 'claude_code.llm_request' || s.name === 'claude_code.tool' || s.name === 'claude_code.tool_result'
      ).slice(-5)
      outputChannel!.appendLine('--- Claude LLM + tool spans (last 5 each) ---')
      for (const s of claudeSpans) dumpSpan(s)

      outputChannel!.show(true)
      vscode.window.showInformationMessage(`TraceRoost: dumped ${codexByType.size} Codex span types + ${claudeSpans.length} Claude spans`)
    })
  )

  // Exports the spans this window's collector holds in memory right now — a debugging aid, not
  // the dashboard's trace export. The files are built first so the dialog can fit them: a save
  // dialog for one file, a folder picker for several (one per agent/endpoint). `target` (a folder)
  // skips the dialog — the integration tests use it; folderArg honours it only under test.
  async function runExport(exporter: typeof exportSpans, redacted: boolean, target?: vscode.Uri) {
    const files: Array<{ name: string; data: Uint8Array }> = []
    await exporter(store!.getSpans(), context.globalStorageUri, {
      writeFile: async (uri, data) => { files.push({ name: path.posix.basename(uri.path), data }) },
    })
    if (files.length === 0) {
      vscode.window.showInformationMessage('TraceRoost: no live OTel spans in memory to export.')
      return
    }
    const defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir())
    const what = redacted ? 'live OTel spans (redacted)' : 'live OTel spans: includes prompts and tool output'
    let uris: vscode.Uri[]
    if (target) {
      uris = files.map(f => vscode.Uri.joinPath(target, f.name))
    } else if (files.length === 1) {
      const picked = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(defaultDir, files[0].name),
        filters: { JSON: ['json'] },
        saveLabel: 'Export',
        title: `Export ${what}`,
      })
      if (!picked) return
      uris = [picked]
    } else {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
        defaultUri: defaultDir,
        openLabel: 'Export Here',
        title: `Export ${what} (${files.length} files, one per agent)`,
      })
      if (!picked?.[0]) return
      uris = files.map(f => vscode.Uri.joinPath(picked[0], f.name))
    }
    for (let i = 0; i < files.length; i++) await vscode.workspace.fs.writeFile(uris[i], files[i].data)

    const REVEAL = 'Reveal'
    const OPEN = 'Open'
    // Not awaited, so the command (and a caller awaiting it) finishes once the files are written.
    void vscode.window.showInformationMessage(
      uris.length === 1
        ? `TraceRoost: exported ${what.split(': ')[0]} to ${uris[0].fsPath}`
        : `TraceRoost: exported ${uris.length} files of ${what.split(': ')[0]} to ${path.dirname(uris[0].fsPath)}`,
      ...(uris.length === 1 ? [OPEN, REVEAL] : [REVEAL]),
    ).then(choice => {
      if (choice === OPEN) void vscode.window.showTextDocument(uris[0], { preview: false })
      else if (choice === REVEAL) void vscode.commands.executeCommand('revealFileInOS', uris[0])
    })
  }
  // Only the integration tests may skip the dialog: any other extension can run these commands,
  // and a folder argument would let it write unredacted prompts somewhere without asking. The
  // development-mode suite runs in ExtensionMode.Test; the shipped-VSIX suite
  // (tests/e2e/vscode/run.mjs) installs the extension normally, so it runs in Production and is
  // recognised by the TRACEROOST_IT_CONFIG its runner puts in the extension host's environment.
  const underIntegrationTest = () =>
    context.extensionMode === vscode.ExtensionMode.Test || !!process.env.TRACEROOST_IT_CONFIG
  const folderArg = (arg: unknown) =>
    underIntegrationTest() && arg instanceof vscode.Uri ? arg : undefined

  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.exportData', (target?: unknown) => runExport(exportSpans, false, folderArg(target)))
  )
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.exportDataRedacted', (target?: unknown) => runExport(exportSpansRedacted, true, folderArg(target)))
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.clearSessions', () => {
      if (!repository || !writer) return
      if (traceRoostDb && !traceRoostDb.isOwner) {
        vscode.window.showInformationMessage('TraceRoost: another VS Code window owns the trace database. Clear it from that window.')
        return
      }
      // Clear DB and live span window
      repository.clearAll()
      store?.clear()
      traceRoostDb?.save()
      // Re-ingest from local log files so log-sourced sessions reappear immediately
      // Refresh both panels to show the cleared state before re-ingestion starts.
      provider.refresh()
      if (repository) DashboardPanel.setRepository(repository)
      // Everything before now is gone from the database for good: the trace manifest never again
      // claims a day before the clear (it would list only what re-reading the logs brings back).
      traceHorizon?.raiseFloor(Date.now())
      if (logReader && startBatchedLoad) {
        historyReadiness.invalidate()
        logReader.clearFileState()
        // 5 s delay so the cleared state is visible before log sessions flow back in.
        // When all files are loaded, do a final refresh so the dashboard reflects
        // the fully re-ingested state.
        setTimeout(() => {
          afterHistoryLoad = () => {
            provider.refresh()
            if (repository) DashboardPanel.setRepository(repository)
          }
          void historyReadiness.load()
        }, 5000)
      }
      writeLastWriteSignal(context.globalStorageUri)
    })
  )

  // ── Reactive configuration changes ──────────────────────────────────────────
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      const cfg = vscode.workspace.getConfiguration('traceRoost')
      if (e.affectsConfiguration('traceRoost.experimentalSignals')) {
        // Applies to traces detected or read from now on; a trace already on screen keeps its list
        // until it is next loaded.
        setExperimentalSignals(cfg.get<boolean>('experimentalSignals', false))
      }
      if (e.affectsConfiguration('traceRoost.enableOtelIngestion') && collector) {
        collector.setIngestionEnabled(cfg.get<boolean>('enableOtelIngestion', true))
      }
      if (e.affectsConfiguration('traceRoost.enableLogIngestion')) {
        const enabled = cfg.get<boolean>('enableLogIngestion', true)
        if (!enabled) {
          clearInterval(logReaderTimer)
          logReaderTimer = undefined
        } else if (!logReaderTimer && runLogScanFn) {
          logReaderTimer = setInterval(runLogScanFn, 30_000)
          runLogScanFn()
        }
      }
      if (
        e.affectsConfiguration('traceRoost.enableOtelIngestion') ||
        e.affectsConfiguration('traceRoost.enableLogIngestion')
      ) {
        DashboardPanel.currentPanel?.update()
      }
    })
  )

  // ── MCP server ───────────────────────────────────────────────────────────────
  const enableMcp = vscode.workspace.getConfiguration('traceRoost').get<boolean>('enableMcpServer', true)
  if (enableMcp) {
    const mcpPort = vscode.workspace.getConfiguration('traceRoost').get<number>('mcpPort', 4316)
    try {
      const mcpServer = await startMcpHttpServer(
        { getSessions: () => repository?.listSessions() ?? [],
          getTimeline: (id) => repository?.loadSessionTimeline(id) ?? [] },
        mcpPort,
        '127.0.0.1',
        '',
        (requested, bound) => outputChannel!.appendLine(`[TraceRoost] Port ${requested} (MCP) was in use; using ${bound} instead.`),
      )
      context.subscriptions.push({ dispose: () => mcpServer.close() })
      const boundMcpPort = (mcpServer.address() as { port: number }).port
      DashboardPanel.boundMcpPort = boundMcpPort
      outputChannel.appendLine(`TraceRoost MCP server → http://127.0.0.1:${boundMcpPort}/mcp`)
      // Offer the server to the editor's own agent (VS Code's chat) at the port it actually bound —
      // package.json's `mcpServerDefinitionProviders` names this id. Absent in older VS Code-family
      // forks that lack the API, where the README's manual `mcp add` steps still apply.
      if (typeof vscode.lm?.registerMcpServerDefinitionProvider === 'function') {
        const mcpUri = vscode.Uri.parse(`http://127.0.0.1:${boundMcpPort}/mcp`)
        context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('traceroost.mcp', {
          provideMcpServerDefinitions: () => [new vscode.McpHttpServerDefinition('TraceRoost', mcpUri)],
        }))
      }
    } catch (err) {
      outputChannel.appendLine(`Failed to start MCP server on port ${mcpPort}: ${err}`)
      vscode.window.showErrorMessage(`TraceRoost: Could not start the MCP server (port ${mcpPort} and nearby ports are all in use). Set traceRoost.mcpPort to a free port.`)
    }
  }

  // ── Cloud: forwarding scheduler ───────────────────────────────────────────────
  // No timer runs unless an org is linked; `syncToLinkState` starts/stops it after link/leave.
  forwardScheduler = cloud.startForwardScheduler({
    notify: (message, kind, action) => {
      // Only the full edition ever passes an action (the core bridge sends nothing); the literal
      // edition check drops the Cloud command reference from the core bundle.
      if (process.env.TRACEROOST_EDITION !== 'core' && action === 'relink') {
        // The machine unlinked itself (its credential was rejected for good): one click links it
        // again — the same consent + browser flow as the command palette's "Link".
        void vscode.window.showWarningMessage(message, 'Re-link').then(choice => {
          if (choice === 'Re-link') void vscode.commands.executeCommand('traceRoost.orgLink')
        })
        DashboardPanel.pushOrgStatus()
        return
      }
      if (process.env.TRACEROOST_EDITION !== 'core' && action === 'update') {
        void vscode.window.showWarningMessage(message, 'Open Extensions').then(choice => {
          if (choice === 'Open Extensions') void vscode.commands.executeCommand('workbench.view.extensions')
        })
        DashboardPanel.pushOrgStatus()
        return
      }
      if (kind === 'warning') vscode.window.showWarningMessage(message)
      else vscode.window.showInformationMessage(message)
    },
    log: (msg) => outputChannel?.appendLine(msg),
    onDrainStart: () => DashboardPanel.pushOrgStatus(),
    onDrainComplete: () => DashboardPanel.pushOrgStatus(),
    recordSent: (count, at) => {
      repository?.recordTraceSent(count, at)
      traceRoostDb?.saveSoon()
    },
    // Only the window that owns the database sends it (see TraceRoostDb), once it is loaded.
    traceManifest: {
      isWriter: () => !!traceRoostDb && traceRoostDb.isOwner && !traceRoostDb.loadError,
      isReady: () => historyReadiness.isReady() && !!repository,
      localHorizonMs: () => (repository ? (traceHorizon ?? new TraceHorizon(null)).horizonMs(repository.sourceExtents()) : null),
      listTraceKeys: (fromMs, toMs) => repository?.listTraceKeys(fromMs, toMs) ?? [],
      countTraces: (fromMs, toMs) => repository?.countTraces(fromMs, toMs) ?? 1,
    },
  })
  context.subscriptions.push({ dispose: () => forwardScheduler?.dispose() })

  // A link made outside this window (`traceroost org link`, another window or server sharing
  // ~/.traceroost) would otherwise go unnoticed until a reload: no forwarding timer, and no
  // history queued. Same owner/readiness gate as the trace manifest above.
  const linkWatcher = cloud.startLinkWatcher({
    allLocalSessions: () => repository?.listSessions({ limit: Infinity }) ?? [],
    isWriter: () => !!traceRoostDb && traceRoostDb.isOwner && !traceRoostDb.loadError,
    isReady: () => historyReadiness.isReady() && !!repository,
    log: (msg) => outputChannel?.appendLine(msg),
    onLinkStateChange: () => DashboardPanel.pushOrgStatus(),
  })
  context.subscriptions.push(linkWatcher)

  // ── Cloud: pricing sync ────────────────────────────────────────────────────────
  // Same "no timer unless linked" invariant as the forwarding scheduler above, on its own
  // (longer) interval — see pricingSync.ts for why it isn't just piggybacked on the drain cadence.
  const pricingSync = cloud.startPricingSync({ onSync: () => DashboardPanel.pushOrgStatus() })
  context.subscriptions.push({ dispose: () => pricingSync.dispose() })

  // ── Status bar ───────────────────────────────────────────────────────────────
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100)
  statusBar.command = 'traceRoost.openDashboard'
  statusBar.tooltip = 'Open TraceRoost Dashboard'
  context.subscriptions.push(statusBar)

  function updateStatusBar() {
    if (collectorConflict) {
      statusBar.text = '$(warning) TraceRoost: not receiving OTel'
      statusBar.tooltip = collectorConflict.owner === 'standalone'
        ? `Not receiving live traces: the TraceRoost background service holds port ${collectorConflict.port}. Click to open this window's dashboard (log history only).`
        : `Not receiving live traces: another application holds port ${collectorConflict.port}; change traceRoost.otlpPort. Click to open the dashboard (log history only).`
      statusBar.color = new vscode.ThemeColor('statusBarItem.warningForeground')
      statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
    } else {
      // collectorFailed alone means another VS Code window already runs the collector and this
      // window reads the shared database — normal operation, so no suffix, just a tooltip hint.
      statusBar.text = '$(graph) TraceRoost'
      statusBar.tooltip = collectorFailed
        ? 'Open TraceRoost Dashboard (collector running in another VS Code window)'
        : 'Open TraceRoost Dashboard'
      statusBar.color = undefined
      statusBar.backgroundColor = undefined
    }
    statusBar.show()
  }

  updateStatusBar()
  context.subscriptions.push(store.onUpdate(updateStatusBar))

  if (collectorConflict) {
    // Already logged/shown in detail where collectorConflict was set, above.
  } else if (collectorFailed) {
    outputChannel.appendLine('TraceRoost active: collector already running in another VS Code window; sharing its database')
  } else {
    // The toast only on the very first activation after install — not after updates or on
    // every window/startup; the status bar item says it's running from then on. The key still
    // records the version, so it is set for anyone who saw the toast under the old per-update rule.
    // The Output panel stays where the user left it; the line is there for anyone who looks.
    const version = String(context.extension.packageJSON.version)
    const toastKey = 'traceRoost.activeToastVersion'
    if (context.globalState.get<string>(toastKey) === undefined) {
      void context.globalState.update(toastKey, version)
      vscode.window.showInformationMessage(`TraceRoost active: listening on port ${port}`)
    }
    outputChannel.appendLine(`TraceRoost active: OTLP collector listening on port ${port}`)
  }

}

// ── Org (TraceRoost Cloud) commands ───────────────────────────────────────────
//
// Every capability here is inert until an org is explicitly linked. Registering the commands
// does nothing on its own — `getOrgStatus()` and `loadCredentials()` touch only local disk.

function registerOrgCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('traceRoost.orgLink', async () => {
      if (cloud.orgStatus().linked) {
        vscode.window.showInformationMessage('TraceRoost: this machine is already linked. Run "TraceRoost: Unlink" first to re-link.')
        return
      }
      const proceed = await vscode.window.showInformationMessage(
        'Link this machine to a TraceRoost Cloud org?\n\nSent: ' + cloud.privacy.sent.join('; ') + '.\n\nNever sent: ' + cloud.privacy.neverSent.join('; ') + '.',
        { modal: true },
        'Open browser to link',
      )
      if (proceed !== 'Open browser to link') return
      try {
        const result = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'TraceRoost: waiting for browser approval…' },
          () => cloud.link({ openUrl: (url: string) => { void vscode.env.openExternal(vscode.Uri.parse(url)) } }),
        )
        vscode.window.showInformationMessage(`TraceRoost: linked to ${result.orgName} as ${result.role}.`)
        forwardScheduler?.syncToLinkState()
        DashboardPanel.currentPanel?.update()
      } catch (err) {
        vscode.window.showErrorMessage(`TraceRoost: link failed: ${(err as Error).message}. Nothing was changed.`)
      }
    }),
    vscode.commands.registerCommand('traceRoost.orgStatus', () => {
      const s = cloud.orgStatus(true)
      vscode.window.showInformationMessage(
        s.linked
          ? `TraceRoost Cloud: linked to ${s.orgName} as ${s.role}. Queue depth ${s.queueDepth ?? 0}, last trace ${s.lastRollupAt ?? 'none yet'}.`
          : 'TraceRoost Cloud: not linked. TraceRoost is working locally and sending nothing anywhere.',
      )
    }),
    vscode.commands.registerCommand('traceRoost.orgLeave', async () => {
      if (!cloud.orgStatus().linked) {
        vscode.window.showInformationMessage('TraceRoost: this machine is not linked.')
        return
      }
      const confirm = await vscode.window.showWarningMessage(
        'Unlink this machine from TraceRoost Cloud? The local credential is deleted and this machine stops forwarding immediately. This does not remove you from the org; an admin can still see you on the roster until they remove you there.',
        { modal: true },
        'Unlink',
      )
      if (confirm !== 'Unlink') return
      const res = await cloud.leave()
      vscode.window.showInformationMessage(
        res.serverRevoked
          ? 'TraceRoost: unlinked. This machine has stopped forwarding.'
          : 'TraceRoost: unlinked locally. Could not reach the server to revoke the token. It will be revoked on next contact, or by an admin from the roster.',
      )
      forwardScheduler?.syncToLinkState()
      DashboardPanel.currentPanel?.update()
    }),
  )
}

// ── Deep links ───────────────────────────────────────────────────────────────
//
// Routed through VS Code's own `vscode://<publisher>.<extension-id>/<path>?<query>` scheme —
// there is no separately-registered custom `traceroost://` or `agentlens://` protocol anywhere,
// only what `registerUriHandler` below catches. The extension's marketplace identity is frozen at
// `agentlens.agentlens-dashboard` (see RELEASING.md), so the real, working links are:
// `vscode://agentlens.agentlens-dashboard/advise?id=<hashed-or-raw-suggestion-id>` and
// `vscode://agentlens.agentlens-dashboard/cohort?repo=<hash>&merged=<YYYY-MM>&window=<30|90>`
// (built by `traceroost/cloud`'s `vscodeDeepLink()`, `src/lib/deepLink.ts` — cloud previously
// generated a bare `traceroost://...` link here that nothing registered and silently did nothing
// when clicked; fixed 2026-09-16). A link from an untrusted source can only cause a local view
// change — never a network call, never a write. Every parameter is validated for shape before
// use, and the cohort hand-off resolves hashes only for repositories on this machine (it is not
// an oracle for testing hashes against).

const HASH_RE = /^[a-f0-9]{64}$/
const MONTH_RE = /^\d{4}-\d{2}$/

function registerUriHandler(context: vscode.ExtensionContext, repo: SessionRepository): void {
  context.subscriptions.push(
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        const params = new URLSearchParams(uri.query)
        const kind = uri.path.replace(/^\//, '') || uri.authority

        if (kind === 'advise') {
          const id = (params.get('id') ?? '').trim()
          if (!HASH_RE.test(id) && !/^[a-z0-9:_]{1,120}$/i.test(id)) {
            vscode.window.showWarningMessage('TraceRoost: that advise link is malformed.')
            return
          }
          vscode.commands.executeCommand('traceRoost.openDashboard')
          setTimeout(() => {
            DashboardPanel.switchToTab('patterns', 'recommendations')
            DashboardPanel.currentPanel?.postToWebview({ type: 'focusSuggestion', id })
          }, 250)
          return
        }

        if (kind === 'patterns') {
          const repoHash = (params.get('repo') ?? '').trim()
          if (!HASH_RE.test(repoHash)) {
            vscode.window.showWarningMessage('TraceRoost: that patterns link is malformed.')
            return
          }
          void (async () => {
            const workspaces = [
              ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath),
              ...new Set(repo.listSessions().map(s => s.workspace).filter(Boolean)),
            ]
            const root = await cloud.resolveRepoHash(repoHash, workspaces)
            if (!root) {
              vscode.window.showInformationMessage('TraceRoost: that repository is not on this machine. Nothing was requested.')
              return
            }
            vscode.commands.executeCommand('traceRoost.openDashboard')
            setTimeout(() => {
              DashboardPanel.switchToTab('patterns', 'recommendations')
              DashboardPanel.sendFilter(undefined, undefined, root)
            }, 250)
          })()
          return
        }

        if (kind === 'cohort') {
          const repoHash = (params.get('repo') ?? '').trim()
          const merged = (params.get('merged') ?? '').trim()
          const window = (params.get('window') ?? '90').trim()
          if (!HASH_RE.test(repoHash) || !MONTH_RE.test(merged) || (window !== '30' && window !== '90')) {
            vscode.window.showWarningMessage('TraceRoost: that cohort link is malformed.')
            return
          }
          void (async () => {
            const workspaces = [
              ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath),
              ...new Set(repo.listSessions().map(s => s.workspace).filter(Boolean)),
            ]
            const root = await cloud.resolveRepoHash(repoHash, workspaces)
            if (!root) {
              vscode.window.showInformationMessage('TraceRoost: that cohort is for a repository this machine does not have. Nothing was requested.')
              return
            }
            vscode.commands.executeCommand('traceRoost.openDashboard')
            setTimeout(() => {
              DashboardPanel.switchToTab('outcomes')
              DashboardPanel.currentPanel?.postToWebview({ type: 'focusCohort', repoRoot: root, merged, windowDays: Number(window) })
            }, 250)
          })()
          return
        }

        if (kind === 'find') {
          // One hash, two possible shapes (findCli.ts's own classify()): a session/trace id
          // (an exact match against this machine's recorded sessions) or a repo_hash (resolved
          // the same way 'patterns' above does). `reporter` is optional — cloud embeds the
          // trace's reporting member's email when it has one (traces-table.tsx), purely so a
          // miss here can point at the right machine instead of a bare "not found".
          const hash = (params.get('hash') ?? params.get('repo') ?? params.get('id') ?? '').trim()
          const reporter = (params.get('reporter') ?? '').trim()
          if (!hash) {
            vscode.window.showWarningMessage('TraceRoost: that find link is malformed.')
            return
          }
          const elsewhereHint = reporter
            ? ` It may be on ${reporter}'s linked machine instead of this one.`
            : ' It may be on a different linked machine.'
          void (async () => {
            const sessions = repo.listSessions()
            const direct = sessions.find(s => matchesTraceId(s, hash))
            // A trace re-keyed for the linked owner is shown in the cloud under its owner id
            // (src/cloud/forward/sessionRekey.ts), which the dashboard's text filter can't match:
            // that one is filtered by its local key instead.
            const session = direct ?? sessions.find(s => cloud.wireSessionId(s.sessionId) === hash.toLowerCase())
            if (session) {
              vscode.commands.executeCommand('traceRoost.openDashboard')
              setTimeout(() => {
                DashboardPanel.switchToTab('sessions')
                DashboardPanel.sendFilter(undefined, undefined, undefined, direct ? hash : session.sessionId)
              }, 250)
              return
            }
            if (HASH_RE.test(hash)) {
              const workspaces = [
                ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath),
                ...new Set(repo.listSessions().map(s => s.workspace).filter(Boolean)),
              ]
              const root = await cloud.resolveRepoHash(hash, workspaces)
              if (root) {
                vscode.commands.executeCommand('traceRoost.openDashboard')
                setTimeout(() => {
                  DashboardPanel.switchToTab('patterns', 'recommendations')
                  DashboardPanel.sendFilter(undefined, undefined, root)
                }, 250)
                return
              }
            }
            vscode.window.showInformationMessage(
              `TraceRoost: that hash/id isn't recorded on this machine.${elsewhereHint}`,
            )
          })()
          return
        }

        vscode.window.showWarningMessage(`TraceRoost: unrecognised link ${uri.toString()}`)
      },
    }),
  )
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Minimal repository shim used when the DB is unavailable. */
function fallbackRepository(store: SessionStore): SessionRepository {
  const noop = {
    run: () => {},
    exec: () => [],
    prepare: () => ({ run: () => {}, step: () => false, get: () => [], reset: () => {}, free: () => {} }),
  }
  const noopStorageUri = vscode.Uri.file('/tmp')
  const fakeReader = new DatabaseReader(noop, noopStorageUri)
  const fakeWriter = new DatabaseWriter(noop, noopStorageUri, () => {})
  return new SessionRepository(fakeReader, fakeWriter, store)
}

async function notifySetupRequired(
  context: vscode.ExtensionContext,
  copilotChanged: boolean,
  claudeChanged: boolean,
  codexChanged: boolean
) {
  if (!copilotChanged && !claudeChanged && !codexChanged) { return }

  const isFirstInstall = !context.globalState.get<string>('traceRoost.installedVersion')
  if (isFirstInstall) {
    context.globalState.update('traceRoost.installedVersion', context.extension.packageJSON.version)
  }

  const files = agentConfigFiles()
  const changed = [
    copilotChanged && { agent: 'Copilot', ...files.copilot },
    claudeChanged && { agent: 'Claude Code', ...files.claude },
    codexChanged && { agent: 'Codex', ...files.codex },
  ].filter((c): c is { agent: string; label: string; open: () => Thenable<unknown> } => !!c)

  const parts: string[] = []
  if (copilotChanged) { parts.push('Reload VS Code to start tracing Copilot.') }
  const cliAgents = [claudeChanged && 'Claude Code', codexChanged && 'Codex'].filter(Boolean).join(' and ')
  if (cliAgents) { parts.push(`Restart ${cliAgents} in your terminal to start tracing ${claudeChanged && codexChanged ? 'them' : 'it'}.`) }

  const updated = changed.map(c => `${c.agent} (${c.label})`).join(', ')
  const message = `TraceRoost: Set up ${updated}. ${parts.join(' ')}`
  const SHOW_CHANGES = 'Show Changes'
  const actions = copilotChanged ? [RELOAD_VSCODE_BUTTON, SHOW_CHANGES] : [SHOW_CHANGES]

  const action = await vscode.window.showInformationMessage(message, ...actions)
  if (action === RELOAD_VSCODE_BUTTON) {
    vscode.commands.executeCommand('workbench.action.reloadWindow')
  } else if (action === SHOW_CHANGES) {
    for (const c of changed) {
      try { await c.open() } catch (err) { outputChannel?.appendLine(`Could not open ${c.label}: ${err}`) }
    }
  }
}

// ── Duplicate-install guard ───────────────────────────────────────────────────

// The one published listing is `agentlens.agentlens-dashboard` (vsce-identity.json, stamped in by
// release.yml). `traceroost.traceroost` is package.json's own id — what an F5 run or a locally
// packed VSIX gets — and is NOT published until the extension-id cutover (runbooks/RELEASING.md).
// So the published copy is always the one to keep; revisit this when the cutover publishes the new id.
const PUBLISHED_ID = 'agentlens.agentlens-dashboard'
const LOCAL_BUILD_ID = 'traceroost.traceroost'

/**
 * Returns true when this activation should bail out. Both ids register the same commands, the same
 * `traceroost` view container and the same OTLP/MCP ports, so only one may run:
 * - we are the published copy and a local build is also installed → keep running, and tell the
 *   user once to uninstall the local build;
 * - we are a local build and the published copy is installed → stand down, unless we were launched
 *   from source (F5 — `.vscode/launch.json` disables the published copy in that window).
 * Never tells anyone to uninstall the published listing.
 */
async function handleDuplicateInstall(context: vscode.ExtensionContext): Promise<boolean> {
  const selfId = context.extension.id.toLowerCase()
  const siblingId = selfId === PUBLISHED_ID ? LOCAL_BUILD_ID : selfId === LOCAL_BUILD_ID ? PUBLISHED_ID : undefined
  if (!siblingId || !vscode.extensions.getExtension(siblingId)) { return false }

  if (selfId === PUBLISHED_ID) {
    outputChannel?.appendLine(
      `A local build of TraceRoost (${LOCAL_BUILD_ID}) is also installed. This Marketplace copy ` +
      `(${PUBLISHED_ID}) keeps running; the local build stands down. Uninstall the local build to remove the duplicate.`,
    )
    const notifiedKey = 'traceRoost.duplicateNotice'
    if (!context.globalState.get<boolean>(notifiedKey)) {
      void context.globalState.update(notifiedKey, true)
      void vscode.window.showWarningMessage(
        `TraceRoost is installed twice: from the Marketplace (${PUBLISHED_ID}) and as a local build ` +
        `(${LOCAL_BUILD_ID}, e.g. a VSIX you installed by hand). Keep the Marketplace one and ` +
        `uninstall the local build (${LOCAL_BUILD_ID}) to avoid duplicate views and port conflicts.`,
        'Show Local Build',
      ).then(pick => {
        if (pick === 'Show Local Build') {
          void vscode.commands.executeCommand('workbench.extensions.search', `@installed ${LOCAL_BUILD_ID}`)
        }
      })
    }
    return false
  }

  // We are the local build and the published copy is installed.
  if (context.extensionMode === vscode.ExtensionMode.Development) {
    outputChannel?.appendLine(
      `Running from source although the Marketplace copy (${PUBLISHED_ID}) is installed; disable it in ` +
      'this window (launch.json passes --disable-extension) to avoid port conflicts.',
    )
    return false
  }
  outputChannel?.appendLine(
    `Standing down: the Marketplace copy of TraceRoost (${PUBLISHED_ID}) is installed and handles ` +
    `everything. This local build (${LOCAL_BUILD_ID}) can be uninstalled.`,
  )
  return true
}

// ── Deactivate ────────────────────────────────────────────────────────────────

export async function deactivate() {
  DashboardPanel.disposePanel()
  if (collector) { await collector.stop() }
  if (writer) { await writer.drain() }
}
