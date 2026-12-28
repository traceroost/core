import { useState, useEffect, useRef } from 'preact/hooks'
import type { McpServerRef } from '../mcpUsage'
import { signal, computed } from '@preact/signals'
import {
  currentWorkspace, filteredSessions, showTraces, vscode,
  repoInfo, repoDisplayName, repoTooltipName, sessionSummary, goToHelp, gitOutcomes, requestGitOutcomesFor,
} from '../state'
import { calcSessionCost } from '../sessionMetrics'
import type { SessionSummaryCard } from '../types'
import {
  changeWindows, windowStats, measureChange, improved, fmtMeasure, changeVerdict, changeHeadline, verdictSummary,
  type ChangeMeasurement, type MeasureRow, type Confidence,
} from '../changeMeasures'
import { getAgentSourceLabel } from '../utils'
import { openAgentSetup } from './Settings'
import { activeTraceFilters, clearTraceFilters } from '../traceFilters'
import {
  generateSuggestions as generateSuggestionsWithCost, SCOPE_PATTERNS, BASH_TOOLS, READ_TOOLS,
  type SuggestionCard, type SuggestionCategory,
} from '../suggestionRules'
import { IconChevron, IconClose, IconGoTo } from '../icons'

// Suggestion rules (IDs, thresholds, text) are shared with the extension host — see
// ../suggestionRules.ts. This file keeps only the UI and its diagnostics.

interface InstructionFile {
  agent: string
  /** Every agent that reads the file (AGENTS.md: Codex, OpenCode, Cursor, Antigravity); falls back to `agent`. */
  agents?: string[]
  label: string
  relativePath: string
  exists: boolean
  content: string
}

interface AppliedRecord {
  id: string
  workspace: string
  category: string
  title: string
  suggestedText: string
  appliedTo: string
  appliedText: string
  appliedAt: string
  appliedAtMs: number
  baselineCostAvg: number
  baselineTurnsAvg: number
  baselineInsufficient: boolean
}

// ── Signals for instruction state ─────────────────────────────────────────────
// All keyed by workspace: the standalone dashboard shows every repo's suggestions at once, and the
// same suggestion id (behavior:high_turns, …) can be applied in one repo and pending in another.

interface WorkspaceFiles { files: InstructionFile[]; missing: boolean; cloudStorage?: boolean; mcpServers?: McpServerRef[] }
export const instructionFilesByWorkspace = signal<Record<string, WorkspaceFiles>>({})
/** The MCP servers each answered repo has set up (names and scope only), for the Advisor. */
export const mcpServersByWorkspace = computed<Record<string, McpServerRef[] | undefined>>(() =>
  Object.fromEntries(Object.entries(instructionFilesByWorkspace.value).map(([ws, f]) => [ws, f.mcpServers])))
/** The open folder's instruction files (extension) — what the Advisor's cost-saving list reads. */
export const instructionFiles = computed<InstructionFile[]>(() =>
  currentWorkspace.value === null ? [] : instructionFilesByWorkspace.value[currentWorkspace.value]?.files ?? [])
/** Applied records for every workspace the host has answered for, each tagged with its workspace. */
export const appliedSuggestions = signal<AppliedRecord[]>([])
export const dismissedByWorkspace = signal<Record<string, Set<string>>>({})

/** Applies the host can still undo exactly (src/instructionUndo.ts): the file goes back as it was,
 *  or is deleted if Apply created it, as long as nothing has changed it since. Keyed workspace + id. */
export interface RecentApply { id: string; workspace: string; appliedTo: string; until: number }
export const recentApplies = signal<Record<string, RecentApply>>({})
const applyKey = (workspace: string, id: string) => `${workspace}\u0000${id}`

/** The host's `instructionApplied` reply. */
export function receiveInstructionApplied(msg: Record<string, unknown>): void {
  const { id, workspace, appliedTo, undoUntil } = msg
  if (typeof id !== 'string' || typeof workspace !== 'string' || typeof undoUntil !== 'number') return
  recentApplies.value = { ...recentApplies.value, [applyKey(workspace, id)]: { id, workspace, appliedTo: String(appliedTo ?? ''), until: undoUntil } }
}

export function undoableApply(workspace: string, id: string, nowMs = Date.now()): RecentApply | null {
  const r = recentApplies.value[applyKey(workspace, id)]
  return r && r.until > nowMs ? r : null
}

function forgetApply(workspace: string, id: string): void {
  const next = { ...recentApplies.value }
  delete next[applyKey(workspace, id)]
  recentApplies.value = next
}

/** Stores an instructionFiles / appliedSuggestions / dismissedSuggestions reply under the workspace
 *  it names (both hosts include it; an older reply without one is taken as the open folder's). */
export function receiveInstructionMessage(msg: Record<string, unknown>): void {
  const ws = typeof msg.workspace === 'string' ? msg.workspace : currentWorkspace.peek()
  if (msg.type === 'instructionFiles' && Array.isArray(msg.files)) {
    if (ws === null) return
    instructionFilesByWorkspace.value = {
      ...instructionFilesByWorkspace.value,
      [ws]: {
        files: msg.files as InstructionFile[], missing: msg.missing === true, cloudStorage: msg.cloudStorage === true,
        mcpServers: Array.isArray(msg.mcpServers) ? (msg.mcpServers as McpServerRef[]).filter(m => m && typeof m.name === 'string') : undefined,
      },
    }
  } else if (msg.type === 'appliedSuggestions' && Array.isArray(msg.records)) {
    const records = msg.records as AppliedRecord[]
    appliedSuggestions.value = ws === null ? records
      : [...appliedSuggestions.value.filter(a => a.workspace !== ws), ...records]
  } else if (msg.type === 'dismissedSuggestions' && Array.isArray(msg.ids)) {
    if (ws === null) return
    dismissedByWorkspace.value = { ...dismissedByWorkspace.value, [ws]: new Set(msg.ids as string[]) }
  }
}

/** True in the standalone dashboard: no open folder, so the Instructions tab groups suggestions by
 *  repo and each group applies into its own repo (the server checks it's one the sessions ran in).
 *  The extension keeps to its window's open folder. */
export function instructionsAcrossWorkspaces(): boolean {
  return currentWorkspace.value === null && window.__STANDALONE__ === true
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const CAT_COLOR: Record<SuggestionCategory, string> = {
  context:   '#4fc3f7',
  behavior:  '#ffb74d',
  prompting: '#ba68c8',
}

const AGENT_LABEL: Record<string, string> = {
  claude_code: 'Claude',
  copilot:     'Copilot',
  codex:       'Codex',
  opencode:    'OpenCode',
  cursor:      'Cursor',
  antigravity: 'Antigravity',
}

function sessionCostUsd(s: SessionSummaryCard): number {
  return calcSessionCost(s).totalUsd
}

function generateSuggestions(sessions: SessionSummaryCard[], existingText: string): SuggestionCard[] {
  return generateSuggestionsWithCost(sessions, existingText, sessionCostUsd)
}

function pct(n: number, total: number): number { return Math.round((n / total) * 100) }

// Sessions per workspace, biggest group first — suggestions are generated per group, never across
// repos (src/instructionAdvisor.ts: "all inputs are workspace-pre-filtered").
function groupByWorkspace(sessions: SessionSummaryCard[]): Map<string, SessionSummaryCard[]> {
  const byRepo = new Map<string, SessionSummaryCard[]>()
  for (const s of sessions) {
    const key = s.workspace ?? ''
    const group = byRepo.get(key)
    if (group) group.push(s)
    else byRepo.set(key, [s])
  }
  return new Map([...byRepo].sort((a, b) => b[1].length - a[1].length))
}

// ── Suggestion generation (pure frontend) ────────────────────────────────────

interface Diagnostics {
  sessionCount: number
  withFiles: number
  withCost: number
  withToolCounts: number
  topFile: { name: string; count: number } | null
  loopSignalTypes: number
  bashHeavy: number
  scopeMatches: number
  scopeRatio: number | null
  scopeRatioUnit: 'cost' | 'turns' | null
  avgTurns: number
  highTurnCount: number
  sources: Record<string, number>
}

function getDiagnostics(sessions: SessionSummaryCard[]): Diagnostics {
  const fileFreq = new Map<string, number>()
  let withFiles = 0; let withCost = 0; let withToolCounts = 0
  const sources: Record<string, number> = {}
  for (const s of sessions) {
    const files = [...(s.filesRead ?? []), ...(s.filesChanged ?? [])]
    if (files.length > 0) withFiles++
    if (sessionCostUsd(s) > 0) withCost++
    if (Object.keys(s.toolCounts ?? {}).length > 0) withToolCounts++
    sources[s.source ?? 'unknown'] = (sources[s.source ?? 'unknown'] ?? 0) + 1
    const seen = new Set<string>()
    for (const f of files) {
      if (!seen.has(f)) { seen.add(f); fileFreq.set(f, (fileFreq.get(f) ?? 0) + 1) }
    }
  }
  const topEntry = [...fileFreq.entries()].sort((a, b) => b[1] - a[1])[0]
  const loopTypes = new Set<string>()
  for (const s of sessions) { for (const sig of s.loopSignals ?? []) loopTypes.add(sig.type) }
  const bashHeavy = sessions.filter(s => {
    const tc = Object.entries(s.toolCounts ?? {})
    const bash = tc.filter(([k]) => BASH_TOOLS.has(k)).reduce((a, [, v]) => a + v, 0)
    const read = tc.filter(([k]) => READ_TOOLS.has(k)).reduce((a, [, v]) => a + v, 0)
    return bash > 0 && read > 0 && bash > read * 3
  }).length
  const withTurns = sessions.filter(s => s.totalLlmCalls > 0)
  const avgTurns = withTurns.length ? withTurns.reduce((a, s) => a + s.totalLlmCalls, 0) / withTurns.length : 0
  const highTurnCount = withTurns.filter(s => s.totalLlmCalls > avgTurns * 1.5).length
  const scopeMatching = sessions.filter(s => SCOPE_PATTERNS.some(re => re.test(s.userRequest ?? '')))
  const scopeMatches = scopeMatching.length
  const avgCost = sessions.length ? sessions.reduce((a, s) => a + sessionCostUsd(s), 0) / sessions.length : 0
  const useCost = avgCost > 0
  const baseline = useCost ? avgCost : avgTurns
  const matchAvg = scopeMatches ? scopeMatching.reduce((a, s) => a + (useCost ? sessionCostUsd(s) : s.totalLlmCalls), 0) / scopeMatches : 0
  return {
    sessionCount: sessions.length, withFiles, withCost, withToolCounts,
    topFile: topEntry ? { name: topEntry[0].replace(/\\/g, '/').split('/').pop() ?? topEntry[0], count: topEntry[1] } : null,
    loopSignalTypes: loopTypes.size, bashHeavy, scopeMatches,
    scopeRatio: baseline > 0 && scopeMatches > 0 ? matchAvg / baseline : null,
    scopeRatioUnit: useCost ? 'cost' : avgTurns > 0 ? 'turns' : null,
    avgTurns, highTurnCount, sources,
  }
}

// ── Formatting helpers ────────────────────────────────────────────────────────



// ── Components ────────────────────────────────────────────────────────────────


function InsufficientDataState({ workspace, count, filtered }: {
  workspace: string | null
  count: number
  /** The unfiltered traces have enough history: it's the active filters (time range, agent,
   *  outcome, search, …) that left too few, so widening them — not waiting — is the fix. */
  filtered: boolean
}) {
  const where = workspace !== null
    ? <><span> in </span><strong style="color:var(--fg)">{workspace}</strong></>
    : ' in one repo'
  return (
    <div style="padding:32px 24px;max-width:480px;margin:0 auto;text-align:center">
      <div style="font-size:12px;color:var(--muted);line-height:1.5">
        {filtered ? (
          <>
            Too few traces match the current filters. TraceRoost needs at least 3 sessions
            {where} to detect patterns.<br />
            Showing: {count} trace{count !== 1 ? 's' : ''}. Widen the time range or clear filters to see suggestions.
          </>
        ) : (
          <>
            Not enough history yet. TraceRoost needs at least 3 sessions
            {where}{' '}to detect patterns.<br />
            Current: {count} trace{count !== 1 ? 's' : ''}.
          </>
        )}
      </div>
    </div>
  )
}

function FileStatusBar({ files }: { files: InstructionFile[] }) {
  if (files.length === 0) return null
  return (
    <div style="display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--border)">
      <span style="font-size:var(--fs-xs);color:var(--muted)">Instruction files:</span>
      {files.map(f => (
        <span
          key={f.agent}
          data-instruction-file-status={f.exists ? 'present' : 'missing'}
          style={`font-size:var(--fs-xs);padding:3px 8px;border-radius:10px;border:1px solid ${f.exists ? '#81c784' : 'var(--border)'};color:${f.exists ? '#81c784' : 'var(--muted)'}`}
        >
          {f.relativePath} · {f.exists ? 'present' : 'not found'}
        </span>
      ))}
    </div>
  )
}

function TextBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  return (
    <div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
        <span style="font-size:11px;color:var(--muted)">{label}</span>
        <button
          onClick={copy}
          style="padding:2px 8px;font-size:var(--fs-xs);border-radius:3px;cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--muted);white-space:nowrap"
        >{copied ? '✓ Copied' : 'Copy'}</button>
      </div>
      <pre style="margin:0;padding:8px;font-size:11px;font-family:monospace;background:var(--vscode-input-background,#3c3c3c);color:var(--vscode-input-foreground,#ccc);border:1px solid var(--vscode-input-border,#555);border-radius:3px;white-space:pre-wrap;word-break:break-word;line-height:1.5">{text}</pre>
    </div>
  )
}

function SuggestionCardView({
  card, files, repoWorkspace, observedAgents, onApply, onDismiss,
}: {
  card: SuggestionCard
  /** Empty when this card can't be applied (no folder to write into): the picker is hidden. */
  files: InstructionFile[]
  /** Shown as a pill when the card isn't already under its repo's group header. */
  repoWorkspace: string | null
  observedAgents: SessionSummaryCard['source'][]
  onApply: (card: SuggestionCard, targetFile: string) => void
  onDismiss: (id: string) => void
}) {
  // Target picker: the detected instruction files (getInstructionFiles) read by agents in use in
  // this repo (filesForAgentsInUse), an existing one first.
  // The host resolves the choice against this card's workspace; a missing file is created on apply.
  const defaultFile = files.find(f => f.exists)?.relativePath ?? files[0]?.relativePath ?? ''
  const [targetFile, setTargetFile] = useState('')
  const [applying, setApplying] = useState(false)
  const chosen = files.some(f => f.relativePath === targetFile) ? targetFile : defaultFile

  // In flight until the host's appliedSuggestions reply hides this card; a refusal or failure
  // (shown by the host as an error) leaves it here, so re-enable after a while.
  useEffect(() => {
    if (!applying) return
    const t = setTimeout(() => setApplying(false), 5000)
    return () => clearTimeout(t)
  }, [applying])

  const catColor = CAT_COLOR[card.category]
  const info = repoInfo.value
  const repoLabel = repoWorkspace ? repoDisplayName(repoWorkspace, info) : null
  const repoTitle = repoWorkspace ? repoTooltipName(repoWorkspace, info) : undefined

  return (
    <div data-suggestion-id={card.id} style="border:1px solid var(--border);border-radius:6px;margin-bottom:10px;overflow:hidden">
      <div style="padding:10px 12px;display:flex;align-items:flex-start;gap:8px">
        <span style={`font-size:var(--fs-xs);padding:2px 6px;border-radius:8px;background:${catColor}22;color:${catColor};text-transform:uppercase;letter-spacing:.3px;flex-shrink:0;margin-top:1px`}>
          {card.category}
        </span>
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;font-weight:600;color:var(--fg)">{card.title}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:2px;line-height:1.4">{card.evidence}</div>
          <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:4px">
            <span style="font-size:var(--fs-xs);color:var(--muted)">Observed in traces:</span>
            {observedAgents.map(agent => (
              <span key={agent} data-observed-agent={agent} style="font-size:var(--fs-xs);padding:1px 5px;border-radius:4px;background:var(--card-bg);color:var(--muted);border:1px solid var(--border)">
                {AGENT_LABEL[agent] ?? agent}
              </span>
            ))}
          </div>
        </div>
        {repoLabel && (
          <span
            title={repoTitle}
            style="font-size:var(--fs-xs);padding:2px 7px;border-radius:8px;background:var(--card-bg);color:var(--muted);border:1px solid var(--border);flex-shrink:0;white-space:nowrap;margin-top:1px"
          >Repo: {repoLabel}</span>
        )}
        <button
          onClick={() => onDismiss(card.id)}
          style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:14px;padding:0 2px;line-height:1;flex-shrink:0"
          title="Dismiss"
          aria-label="Dismiss"
        ><IconClose size={12} /></button>
      </div>

      <div style="padding:10px 12px;border-top:1px solid var(--border);background:var(--card-bg);display:flex;flex-direction:column;gap:10px">
        <TextBlock label="Recommended addition:" text={card.suggestedText} />
        <TextBlock label="Ask your agent:" text={card.inquiryText} />
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <button
            onClick={() => showTraces(card.evidenceSessions, 'from instruction suggestion')}
            style="padding:2px 8px;font-size:var(--fs-xs);border-radius:3px;cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--muted);white-space:nowrap"
            title="View the traces that triggered this suggestion"
          >View traces <IconGoTo size={10} /></button>
          {files.length > 0 && (
            <div style="display:flex;align-items:center;gap:4px;margin-left:auto;min-width:0">
              <select
                aria-label="Instruction file to apply to"
                value={chosen}
                disabled={applying}
                onChange={e => setTargetFile((e.target as HTMLSelectElement).value)}
                style="padding:2px 4px;font-size:var(--fs-xs);border-radius:3px;border:1px solid var(--border);background:var(--vscode-input-background,transparent);color:var(--muted);cursor:pointer;min-width:0;max-width:180px"
              >
                {files.map(f => (
                  <option key={f.relativePath} value={f.relativePath}>
                    {f.relativePath}{f.exists ? '' : ' (create)'}
                  </option>
                ))}
              </select>
              <button
                onClick={() => { setApplying(true); onApply(card, chosen) }}
                disabled={applying || !chosen}
                aria-busy={applying}
                style={`padding:2px 8px;font-size:var(--fs-xs);border-radius:3px;cursor:${applying ? 'default' : 'pointer'};border:1px solid var(--border);background:transparent;color:var(--fg);white-space:nowrap;opacity:${applying ? 0.6 : 1}`}
                title={`Append the recommended addition to ${chosen}`}
              >{applying ? 'Applying…' : 'Apply'}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}


/** An applied suggestion's number, 1 = the earliest applied: the same on its Results card and on
 *  the weekly-limit chart's marker (PlanLimits.tsx), so the two can be matched at a glance. */
export function appliedNumber(rec: { id: string; workspace: string }): number {
  const ordered = [...appliedSuggestions.value].sort((a, b) => a.appliedAtMs - b.appliedAtMs)
  return ordered.findIndex(a => a.id === rec.id && a.workspace === rec.workspace) + 1
}

const GOOD = 'var(--vscode-charts-green, #81c784)'
const BAD = 'var(--vscode-errorForeground, #e57373)'
const measureColor = (m: MeasureRow) => (m.flat ? 'var(--muted)' : improved(m) ? GOOD : BAD)

/** One measure as a dumbbell (cloud's change-cards.tsx): a hollow dot before, a filled dot after,
 *  the bar between them coloured by direction, the values printed at both ends. */
function Dumbbell({ m }: { m: MeasureRow }) {
  const W = 160
  const max = m.format === 'pct' ? 1 : Math.max(m.before, m.after) * 1.15 || 1
  const x = (v: number) => 6 + (Math.max(0, v) / max) * (W - 12)
  const color = measureColor(m)
  return (
    <svg width={W} height={14} role="img" aria-label={`${m.label}: ${fmtMeasure(m, m.before)} before, ${fmtMeasure(m, m.after)} after`} style="display:block">
      <line x1={6} x2={W - 6} y1={7} y2={7} stroke="var(--border)" stroke-width={2} stroke-linecap="round" />
      <line x1={x(m.before)} x2={x(m.after)} y1={7} y2={7} stroke={color} stroke-width={4} stroke-linecap="round" />
      <circle cx={x(m.before)} cy={7} r={4} fill="var(--bg, #1e1e1e)" stroke="var(--muted)" stroke-width={1.5} />
      <circle cx={x(m.after)} cy={7} r={4} fill={color} />
    </svg>
  )
}

const CONFIDENCE_LABEL: Record<Confidence, string> = { insufficient: 'measuring', medium: 'medium confidence', high: 'high confidence' }

/** The traces one applied suggestion is measured on: this repo's loaded traces (every one, not just
 *  the filtered view, like cloud's change windows) from the agents that read the file it went into. */
function changeSessions(record: AppliedRecord): SessionSummaryCard[] {
  const all = (sessionSummary.value?.sessions ?? []).filter(s => (s.workspace ?? '') === record.workspace)
  const file = (instructionFilesByWorkspace.value[record.workspace]?.files ?? []).find(f => f.relativePath === record.appliedTo)
  const readers = file ? new Set(file.agents ?? [file.agent]) : null
  return readers ? all.filter(s => readers.has(s.source)) : all
}

export function measureApplied(record: AppliedRecord): { measurement: ChangeMeasurement; before: SessionSummaryCard[]; after: SessionSummaryCard[] } {
  const { before, after } = changeWindows(changeSessions(record), record.appliedAtMs)
  const outcomes = gitOutcomes.value
  const outcomeOf = (s: SessionSummaryCard) => outcomes[s.sessionId]?.overall
  return { measurement: measureChange(windowStats(before, outcomeOf), windowStats(after, outcomeOf)), before, after }
}

function AppliedCard({
  record,
  onRemove,
  onViewBefore,
  onViewAfter,
  canUndo = false,
}: {
  record: AppliedRecord
  canUndo?: boolean
  onRemove: (id: string) => void
  onViewBefore: (ids: Set<string>) => void
  onViewAfter: (ids: Set<string>) => void
}) {
  const catColor = CAT_COLOR[(record.category as SuggestionCategory)] ?? '#888'
  const { measurement: c, before, after } = measureApplied(record)
  // "Landed" needs each trace's git outcome; ask for the ones not fetched yet.
  const ids = [...before, ...after].map(s => s.sessionId).join('|')
  useEffect(() => { requestGitOutcomesFor([...before, ...after]) }, [ids])
  const verdict = changeVerdict(c)

  return (
    <div data-applied-id={record.id} data-verdict={verdict} style="border:1px solid var(--border);border-radius:6px;margin-bottom:8px;overflow:hidden">
      <div style="padding:10px 12px;display:flex;align-items:flex-start;gap:8px">
        <span style={`font-size:var(--fs-xs);padding:2px 6px;border-radius:8px;background:${catColor}22;color:${catColor};text-transform:uppercase;letter-spacing:.3px;flex-shrink:0;margin-top:1px`}>
          {record.category}
        </span>
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">
            <span style="font-size:12px;font-weight:600;color:var(--fg)"><span style="color:var(--muted);font-variant-numeric:tabular-nums">{appliedNumber(record)}.</span> {record.title}</span>
            <span data-confidence={c.confidence} style={`margin-left:auto;font-size:var(--fs-xs);padding:1px 6px;border-radius:10px;border:1px solid var(--border);color:${c.confidence === 'insufficient' ? 'var(--muted)' : 'var(--fg)'}`}>
              {CONFIDENCE_LABEL[c.confidence]}
            </span>
          </div>
          <div style="font-size:11px;color:var(--muted)">Applied to {record.appliedTo} on {record.appliedAt.slice(0, 10)}</div>
          <p data-change-headline style="font-size:12px;color:var(--fg);margin:6px 0 0">{changeHeadline(c)}</p>

          {c.measures.length > 0 && (
            <div class="h-scroll-hint" style="margin-top:6px">
              <table style="border-collapse:collapse">
                <tbody>
                  {c.measures.map(m => (
                    <tr key={m.id} data-measure={m.id}>
                      <td style="padding:2px 10px 2px 0;font-size:11px;white-space:nowrap">{m.label}</td>
                      <td style="padding:2px 6px;font-size:11px;text-align:right;color:var(--muted);font-variant-numeric:tabular-nums">{fmtMeasure(m, m.before)}</td>
                      <td style="padding:2px"><Dumbbell m={m} /></td>
                      <td style="padding:2px 6px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums">{fmtMeasure(m, m.after)}</td>
                      <td style={`padding:2px 0 2px 6px;font-size:var(--fs-xs);color:${measureColor(m)}`}>{m.flat ? 'about the same' : improved(m) ? 'better' : 'worse'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:2px">Hollow dot: before (up to 60 days). Filled dot: after. Per trace, so a lighter week doesn't count as a saving.</div>
            </div>
          )}
          {c.modelShift && (
            <p style="font-size:11px;color:var(--vscode-editorWarning-foreground, #cca700);margin:6px 0 0">
              Model mix also changed: {c.modelShift.model} went from {Math.round(c.modelShift.before * 100)}% to {Math.round(c.modelShift.after * 100)}% of these traces, so part of any difference may be the model, not the file.
            </p>
          )}

          <details style="margin-top:6px">
            <summary style="cursor:pointer;font-size:var(--fs-xs);color:var(--muted)">What was added</summary>
            <div style="font-size:var(--fs-xs);font-family:monospace;color:var(--muted);margin-top:4px;white-space:pre-wrap;line-height:1.4">{record.appliedText}</div>
          </details>

          <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
            {before.length > 0 && (
              <button
                onClick={() => onViewBefore(new Set(before.map(s => s.sessionId)))}
                style="padding:2px 8px;font-size:var(--fs-xs);border-radius:4px;cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--muted)"
              >View {before.length} before <IconGoTo size={10} /></button>
            )}
            {after.length > 0 && (
              <button
                onClick={() => onViewAfter(new Set(after.map(s => s.sessionId)))}
                style="padding:2px 8px;font-size:var(--fs-xs);border-radius:4px;cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--muted)"
              >View {after.length} after <IconGoTo size={10} /></button>
            )}
          </div>
        </div>
        <button
          onClick={() => onRemove(record.id)}
          style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:11px;padding:0;white-space:nowrap"
          title={canUndo
            ? `Put ${record.appliedTo} back exactly as it was before Apply, and move this back to pending`
            : 'Remove from instruction file and move back to pending'}
        >{canUndo ? 'Undo' : 'Remove'}</button>
      </div>
    </div>
  )
}

// ── One workspace's suggestions ──────────────────────────────────────────────

interface WorkspaceView {
  /** '' for traces with no recorded folder. */
  workspace: string
  sessions: SessionSummaryCard[]
  /** Only the files read by agents with traces in this repo — see filesForAgentsInUse. */
  files: InstructionFile[]
  /** The host reports this folder no longer exists on disk. */
  missing: boolean
  /** The host has answered for this folder's instruction files (false while still being asked). */
  loaded: boolean
  /** The host doesn't read this folder: it's in macOS cloud storage (standalone/desktop only,
   *  src/projectAccess.ts) — suggestions can't be applied, and existing files aren't known. */
  cloudStorage: boolean
  pending: SuggestionCard[]
  applied: AppliedRecord[]
}

// The status bar and Apply picker list only the files read by agents that have worked in this repo:
// a missing Cursor rule is clutter where only Claude Code runs, and Apply shouldn't default to
// creating CLAUDE.md for a Codex user. Read from every loaded trace of the repo, not the filtered
// set, so the header's Agent or time filter doesn't hide a file still in use.
function filesForAgentsInUse(workspace: string, files: InstructionFile[]): InstructionFile[] {
  const inUse = new Set<string>()
  for (const s of sessionSummary.value?.sessions ?? []) {
    if ((s.workspace ?? '') === workspace) inUse.add(s.source)
  }
  return files.filter(f => (f.agents ?? [f.agent]).some(a => inUse.has(a)))
}

function workspaceView(workspace: string, sessions: SessionSummaryCard[]): WorkspaceView {
  const entry = instructionFilesByWorkspace.value[workspace]
  const allFiles = entry?.files ?? []
  const files = filesForAgentsInUse(workspace, allFiles)
  const applied = appliedSuggestions.value.filter(a => a.workspace === workspace)
  const appliedIds = new Set(applied.map(a => a.id))
  const dismissed = dismissedByWorkspace.value[workspace]
  // Existing instruction text suppresses suggestions it already covers.
  const existingText = allFiles.map(f => f.content).join('\n')
  const pending = generateSuggestions(sessions, existingText)
    .filter(s => !appliedIds.has(s.id) && !dismissed?.has(s.id))
  return { workspace, sessions, files, missing: entry?.missing === true, cloudStorage: entry?.cloudStorage === true, loaded: entry !== undefined, pending, applied }
}

const viewTraces = (ids: Set<string>) => showTraces(ids, 'from instruction suggestion')

function sectionLabel(text: string, count: number) {
  return (
    <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.3px;margin-bottom:8px;display:flex;align-items:center;gap:6px">
      {text}
      <span style="font-size:var(--fs-xs);background:var(--card-bg);border-radius:8px;padding:1px 6px;border:1px solid var(--border)">{count}</span>
    </div>
  )
}

/** The top of a repo's applied list: how many changes measured better, flat or worse. */
function VerdictSummary({ applied }: { applied: AppliedRecord[] }) {
  const text = verdictSummary(applied.map(rec => changeVerdict(measureApplied(rec).measurement)))
  if (!text) return null
  return <p data-verdict-summary style="font-size:12px;font-weight:600;color:var(--fg);margin:0 0 8px">{text}</p>
}

/** One workspace's pending suggestions (Advisor › Recommendations) or applied ones (Advisor ›
 *  Results), per `show`. `canApply` false hides the target picker and Apply (nowhere to write);
 *  `repoPill` labels each card with its repo when no group header does. */
function WorkspaceSuggestions({ view, canApply, repoPill, show }: { view: WorkspaceView; canApply: boolean; repoPill: boolean; show: 'pending' | 'applied' }) {
  const { workspace, pending, applied, sessions } = view

  function handleApply(card: SuggestionCard, targetFile: string) {
    if (vscode) {
      vscode.postMessage({
        type: 'applyInstructionSuggestion',
        id: card.id, workspace, targetFile, appliedText: card.suggestedText,
        category: card.category, title: card.title, suggestedText: card.suggestedText,
      })
    } else {
      // No host at all (a bare preview): optimistically add to the applied list.
      appliedSuggestions.value = [
        ...appliedSuggestions.value,
        {
          id: card.id, workspace, category: card.category, title: card.title,
          suggestedText: card.suggestedText, appliedTo: targetFile,
          appliedText: card.suggestedText, appliedAt: new Date().toISOString(), appliedAtMs: Date.now(),
          baselineCostAvg: 0, baselineTurnsAvg: 0, baselineInsufficient: true,
        },
      ]
    }
  }

  function handleDismiss(id: string) {
    const prev = dismissedByWorkspace.value
    dismissedByWorkspace.value = { ...prev, [workspace]: new Set([...(prev[workspace] ?? []), id]) }
    if (vscode && workspace) vscode.postMessage({ type: 'dismissInstructionSuggestion', id, workspace })
  }

  function handleRemove(id: string) {
    appliedSuggestions.value = appliedSuggestions.value.filter(a => !(a.id === id && a.workspace === workspace))
    forgetApply(workspace, id)
    if (vscode) vscode.postMessage({ type: 'removeInstructionSuggestion', id, workspace })
  }

  // The newest apply in this repo that can still be undone, shown above its Recommendations.
  const undoable = Object.values(recentApplies.value)
    .filter(r => r.workspace === workspace && r.until > Date.now() && applied.some(a => a.id === r.id))
    .sort((a, b) => b.until - a.until)[0]
  const undoTitle = undoable ? applied.find(a => a.id === undoable.id)?.title : undefined

  return (
    <>
      {show === 'pending' && undoable && (
        <div data-undo-apply role="status" style="display:flex;align-items:center;gap:8px;padding:6px 10px;margin:0 0 8px;border:1px solid var(--border);border-radius:4px;font-size:12px">
          <span style="flex:1;min-width:0">Added{undoTitle ? ` “${undoTitle}”` : ''} to {undoable.appliedTo}.</span>
          <button
            onClick={() => handleRemove(undoable.id)}
            style="padding:2px 8px;font-size:var(--fs-xs);border-radius:3px;cursor:pointer;border:1px solid var(--border);background:transparent;color:var(--fg)"
            title={`Put ${undoable.appliedTo} back exactly as it was before Apply`}
          >Undo</button>
        </div>
      )}
      {show === 'pending' && pending.length > 0 && (
        <>
          {sectionLabel('Pending', pending.length)}
          {pending.map(card => (
            <SuggestionCardView
              key={card.id}
              card={card}
              files={canApply ? view.files : []}
              repoWorkspace={repoPill && workspace ? workspace : null}
              observedAgents={[...new Set(sessions
                .filter(s => card.evidenceSessions.includes(s.sessionId))
                .map(s => s.source))]}
              onApply={handleApply}
              onDismiss={handleDismiss}
            />
          ))}
        </>
      )}

      {show === 'applied' && applied.length > 0 && (
        <div>
          {sectionLabel('Applied', applied.length)}
          <VerdictSummary applied={applied} />
          {applied.map(rec => (
            <AppliedCard
              key={rec.id}
              record={rec}
              canUndo={undoableApply(workspace, rec.id) !== null}
              onRemove={handleRemove}
              onViewBefore={viewTraces}
              onViewAfter={viewTraces}
            />
          ))}
        </div>
      )}
    </>
  )
}

// What the "no suggestions yet" state leads with: one plain sentence on what's missing, and the
// next step. The raw diagnostic counts and rule thresholds stay available under Details.
function diagnosticsSummary(diag: Diagnostics): { text: string; needsSetup: boolean } {
  const n = diag.sessionCount
  const traces = `${n} trace${n === 1 ? '' : 's'}`
  if (diag.withFiles === 0 && diag.withToolCounts === 0) {
    return { needsSetup: true, text: `None of these ${traces} recorded which files or tools the agent used, which usually means they came from log files only. Suggestions are built from that detail, so set up your agents to send full traces.` }
  }
  if (diag.withFiles === 0) {
    return { needsSetup: true, text: `None of these ${traces} recorded which files the agent read or changed, which most suggestions are built from. Setting up your agents to send full traces adds it.` }
  }
  return { needsSetup: false, text: `No pattern shows up often enough across these ${traces} to suggest an instruction-file change yet. Suggestions appear here as more traces come in.` }
}

function DiagnosticsPanel({ sessions }: { sessions: SessionSummaryCard[] }) {
  const diag = getDiagnostics(sessions)
  const summary = diagnosticsSummary(diag)
  const missing = (have: number) => `color:${have > 0 ? 'var(--fg)' : 'var(--muted)'}`
  return (
    <div style="padding:16px 0">
      <p style="font-size:12px;color:var(--fg);margin:0 0 8px;line-height:1.5">{summary.text}</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;font-size:11px">
        {summary.needsSetup && <button type="button" class="btn-primary" onClick={openAgentSetup}>Set up agents</button>}
        <button type="button" class="link-btn" onClick={() => goToHelp(summary.needsSetup ? 'help-config' : 'help-advisor')}>
          {summary.needsSetup ? 'How setup works' : 'How suggestions work'}
        </button>
      </div>
      <details style="border:1px solid var(--border);border-radius:6px;padding:8px 14px;font-size:11px;color:var(--muted)">
        <summary style="cursor:pointer;color:var(--fg);font-weight:600">Details</summary>
        <div style="font-weight:600;color:var(--fg);margin:8px 0 6px">Data available</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 16px">
          <span>Agents</span>
          <span style="color:var(--fg)">{Object.entries(diag.sources).map(([k, v]) => `${getAgentSourceLabel(k)}: ${v}`).join(', ') || 'none'}</span>
          <span>Traces with file data</span>
          <span style={missing(diag.withFiles)}>{diag.withFiles} of {diag.sessionCount}</span>
          <span>Traces with cost data</span>
          <span style={missing(diag.withCost)}>{diag.withCost} of {diag.sessionCount}</span>
          <span>Traces with tool counts</span>
          <span style={missing(diag.withToolCounts)}>{diag.withToolCounts} of {diag.sessionCount}</span>
          <span>Most-touched file</span>
          <span style="color:var(--fg)">{diag.topFile ? `${diag.topFile.name} (${diag.topFile.count} traces, ${pct(diag.topFile.count, diag.sessionCount)}%)` : 'none'}</span>
          <span>Loop signal types</span>
          <span style="color:var(--fg)">{diag.loopSignalTypes}</span>
          <span>Bash-heavy traces</span>
          <span style="color:var(--fg)">{diag.bashHeavy}</span>
          <span>Avg turns per trace</span>
          <span style="color:var(--fg)">{diag.avgTurns > 0 ? diag.avgTurns.toFixed(1) : 'no data'}</span>
          <span>High-turn traces</span>
          <span style="color:var(--fg)">{diag.highTurnCount} of {diag.sessionCount}{diag.avgTurns > 0 ? ` (need ≥15% and avg ≥8)` : ''}</span>
          <span>Open-ended prompts</span>
          <span style="color:var(--fg)">{diag.scopeMatches}{diag.scopeRatio !== null ? ` (${diag.scopeRatio.toFixed(2)}× avg ${diag.scopeRatioUnit}, need ≥1.4×)` : diag.scopeMatches > 0 ? ' (no cost or turn data)' : ''}</span>
        </div>
        <div style="margin-top:8px;font-size:var(--fs-xs);color:var(--muted)">
          Thresholds: hot file ≥20% · loop signal ≥20% · terminal-heavy ≥3 traces · high turns ≥15% at avg≥8 · open-ended prompts ≥2 at 1.4× avg turns
        </div>
      </details>
    </div>
  )
}

const noteStyle = 'margin-bottom:12px;padding:8px 12px;font-size:11px;color:var(--muted);line-height:1.5;background:var(--card-bg);border:1px solid var(--border);border-radius:4px'

// Repos whose group is collapsed, remembered per viewer across reloads (a convenience only: every
// group starts expanded if storage is unavailable).
const COLLAPSED_STORAGE_KEY = 'traceroost-instructions-collapsed-repos'

function readCollapsed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '[]')
    if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === 'string'))
  } catch { /* localStorage unavailable or corrupt — everything expanded */ }
  return new Set()
}

const collapsedWorkspaces = signal<Set<string>>(readCollapsed())

function setCollapsed(next: Set<string>): void {
  collapsedWorkspaces.value = next
  try {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...next]))
  } catch { /* localStorage unavailable — the choice just won't survive a reload */ }
}

function toggleCollapsed(workspace: string): void {
  const next = new Set(collapsedWorkspaces.value)
  if (next.has(workspace)) next.delete(workspace)
  else next.add(workspace)
  setCollapsed(next)
}

function WorkspaceGroup({ view, canApply, highlight, part }: { view: WorkspaceView; canApply: boolean; highlight: boolean; part: InstructionsPart }) {
  const { workspace, missing, cloudStorage, pending, applied, sessions } = view
  const info = repoInfo.value
  const collapsed = collapsedWorkspaces.value.has(workspace)
  const sort = repoSort.value
  // Each header shows every value the repos can be sorted by; the one they're sorted by now stands
  // out, so the order explains itself.
  const metric = (key: RepoSort, text: string) => (
    <span data-repo-metric={key} data-sorted={highlight && sort === key ? '' : undefined}
      style={highlight && sort === key ? 'color:var(--fg);font-weight:600' : undefined}>{text}</span>
  )
  const lastMs = lastActiveMs(sessions)
  const bodyId = `instructions-repo-${encodeURIComponent(workspace || 'none')}`
  const note = !workspace
    ? 'These traces recorded no repo folder, so their suggestions are for reference only.'
    : missing ? 'This folder no longer exists on this machine, so suggestions can\'t be applied here.'
    : cloudStorage ? 'This folder is in OneDrive, Dropbox, Google Drive or Box, which TraceRoost doesn\'t read (macOS would ask for access), so its instruction files aren\'t checked and suggestions can\'t be applied here. Turn on Settings → Projects in cloud storage to include it.'
    : null
  return (
    <section
      data-instructions-workspace={workspace}
      style="margin-bottom:14px;border:1px solid var(--border);border-left:3px solid var(--accent);border-radius:6px;overflow:hidden"
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-controls={bodyId}
        onClick={() => toggleCollapsed(workspace)}
        title={workspace ? repoTooltipName(workspace, info) : undefined}
        style={`display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;width:100%;min-width:0;padding:10px 12px;border:none;${collapsed ? '' : 'border-bottom:1px solid var(--border);'}background:var(--card-bg);color:var(--fg);font:inherit;text-align:left;cursor:pointer`}
      >
        <span aria-hidden="true" style="flex-shrink:0;width:10px;display:inline-flex;color:var(--muted)"><IconChevron direction={collapsed ? 'right' : 'down'} size={10} /></span>
        <span style="display:flex;flex-direction:column;gap:2px;flex:1 1 220px;min-width:0">
          <span style="font-size:14px;font-weight:600;overflow-wrap:anywhere">
            {workspace ? `Repo: ${repoDisplayName(workspace, info)}` : 'No repo recorded'}
          </span>
          {workspace && (
            <span style="font-size:var(--fs-xs);font-family:monospace;color:var(--muted);overflow-wrap:anywhere">{workspace}</span>
          )}
        </span>
        {missing && (
          <span style="flex-shrink:0;font-size:var(--fs-xs);color:var(--muted)">folder missing</span>
        )}
        <span data-instructions-counts style="margin-left:auto;display:flex;flex-wrap:wrap;gap:0 6px;font-size:var(--fs-xs);color:var(--muted);white-space:nowrap">
          {metric('traces', `${sessions.length} trace${sessions.length !== 1 ? 's' : ''}`)}
          <span aria-hidden="true">·</span>
          {metric('recent', lastMs ? lastActiveLabel(lastMs) : 'no date')}
          <span aria-hidden="true">·</span>
          {metric('pending', `${pending.length} pending`)}
          {applied.length > 0 && <><span aria-hidden="true">·</span><span>{applied.length} applied</span></>}
        </span>
      </button>
      {!collapsed && (
        <div id={bodyId}>
          {part === 'files' && canApply && !missing && !cloudStorage && <FileStatusBar files={view.files} />}
          {part === 'files' ? (
            (note || !canApply || view.files.length === 0) && (
              <div style="padding:10px 12px 2px">
                <div style={noteStyle}>{note ?? (!canApply
                  ? 'Open this repo\'s folder in VS Code to check its instruction files.'
                  : !view.loaded ? 'Checking this repo\'s instruction files…'
                  : 'No agent with traces here has an instruction file TraceRoost knows how to check.')}</div>
              </div>
            )
          ) : (
            <div style="padding:10px 12px 2px">
              {note && part === 'suggestions' && <div style={noteStyle}>{note}</div>}
              <WorkspaceSuggestions view={view} canApply={canApply && !!workspace && !missing && !cloudStorage} repoPill={false}
                show={part === 'results' ? 'applied' : 'pending'} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

// ── Repo order and the header filters ─────────────────────────────────────────

type RepoSort = 'traces' | 'pending' | 'recent' | 'name'

const REPO_SORT_OPTIONS: Array<{ id: RepoSort; label: string }> = [
  { id: 'traces',  label: 'Most traces' },
  { id: 'pending', label: 'Most pending' },
  { id: 'recent',  label: 'Most recent activity' },
  { id: 'name',    label: 'Name A–Z' },
]

const REPO_SORT_STORAGE_KEY = 'traceroost-instructions-repo-sort'

function readRepoSort(): RepoSort {
  try {
    const v = localStorage.getItem(REPO_SORT_STORAGE_KEY)
    if (REPO_SORT_OPTIONS.some(o => o.id === v)) return v as RepoSort
  } catch { /* localStorage unavailable — fall back to the default every load */ }
  return 'traces'
}

const repoSort = signal<RepoSort>(readRepoSort())

function setRepoSort(sort: RepoSort): void {
  repoSort.value = sort
  try {
    localStorage.setItem(REPO_SORT_STORAGE_KEY, sort)
  } catch { /* localStorage unavailable — the choice just won't survive a reload */ }
}

function lastActiveMs(sessions: SessionSummaryCard[]): number {
  let latest = 0
  for (const s of sessions) {
    const ms = s.startTime ? Date.parse(s.startTime) : NaN
    if (ms > latest) latest = ms
  }
  return latest
}

function lastActiveLabel(ms: number): string {
  const mins = Math.floor((Date.now() - ms) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  if (mins < 24 * 60) return `${Math.floor(mins / 60)}h ago`
  if (mins < 30 * 24 * 60) return `${Math.floor(mins / (24 * 60))}d ago`
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// Ties fall back to the repo name, so the order never depends on which trace loaded first.
// "No repo recorded" always goes last: nothing in it can be applied anywhere.
function sortViews(views: WorkspaceView[], sort: RepoSort): WorkspaceView[] {
  const info = repoInfo.value
  const name = (v: WorkspaceView) => v.workspace ? repoDisplayName(v.workspace, info) : ''
  const by: Record<RepoSort, (a: WorkspaceView, b: WorkspaceView) => number> = {
    traces:  (a, b) => b.sessions.length - a.sessions.length,
    pending: (a, b) => b.pending.length - a.pending.length || b.sessions.length - a.sessions.length,
    recent:  (a, b) => lastActiveMs(b.sessions) - lastActiveMs(a.sessions),
    name:    () => 0,
  }
  return [...views].sort((a, b) =>
    Number(!a.workspace) - Number(!b.workspace) || by[sort](a, b) || name(a).localeCompare(name(b)))
}

// The header's filters narrow which traces the suggestions come from, so say so here rather than
// leave a repo's missing suggestions or a changed order unexplained.
function FilterNotice({ traceCount, multiRepo }: { traceCount: number; multiRepo: boolean }) {
  const filters = activeTraceFilters()
  if (filters.length === 0) return null
  const traces = `${traceCount} matching trace${traceCount !== 1 ? 's' : ''}`
  return (
    <div data-instructions-filter-notice role="note" style={noteStyle + ';display:flex;align-items:flex-start;gap:12px'}>
      <span style="flex:1;min-width:0">
        <strong style="color:var(--fg)">Filtered:</strong>{' '}
        {filters.map(f => `${f.label}: ${f.value}`).join(' · ')}
        <br />
        {multiRepo
          ? `Suggestions, counts and repo order below use only the ${traces}.`
          : `Suggestions below use only the ${traces} in this repo.`}
      </span>
      <button type="button" class="link-btn" style="flex-shrink:0;white-space:nowrap" onClick={clearTraceFilters}>Clear filters</button>
    </div>
  )
}

function RepoToolbar({ workspaces }: { workspaces: string[] }) {
  const collapsed = collapsedWorkspaces.value
  const allCollapsed = workspaces.every(ws => collapsed.has(ws))
  const allExpanded = workspaces.every(ws => !collapsed.has(ws))
  const btn = 'background:none;border:none;padding:0;font:inherit;font-size:var(--fs-xs);color:var(--accent);cursor:pointer'
  return (
    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin-bottom:8px;font-size:var(--fs-xs);color:var(--muted)">
      <span>{workspaces.length} repos</span>
      <label style="display:flex;align-items:center;gap:5px">
        Sort by
        <select
          value={repoSort.value}
          onChange={e => setRepoSort((e.target as HTMLSelectElement).value as RepoSort)}
          style="font-size:var(--fs-xs);padding:1px 4px;background:var(--card-bg);color:var(--fg);border:1px solid var(--border);border-radius:4px"
        >
          {REPO_SORT_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
      <span style="margin-left:auto;display:flex;gap:12px">
        <button type="button" style={btn} disabled={allExpanded} onClick={() => {
          const next = new Set(collapsed); for (const ws of workspaces) next.delete(ws); setCollapsed(next)
        }}>Expand all</button>
        <button type="button" style={btn} disabled={allCollapsed} onClick={() => {
          const next = new Set(collapsed); for (const ws of workspaces) next.add(ws); setCollapsed(next)
        }}>Collapse all</button>
      </span>
    </div>
  )
}

// ── Main tab component ────────────────────────────────────────────────────────

function NothingAppliedYet() {
  return (
    <div class="view-empty" data-instructions-empty="results">
      Nothing applied yet. Apply a suggestion under Recommendations, and how traces changed after it
      shows here once a few more come in.
    </div>
  )
}

/** Which Advisor view this renders into: pending suggestions (Recommendations), each repo's files
 *  (Instruction files), or applied suggestions and their effect (Results). */
export type InstructionsPart = 'suggestions' | 'files' | 'results'

/** Pending suggestions across the repos this view covers: the Recommendations count in Advisor's
 *  menu. Same scoping as Instructions() below (the open folder, else each repo with 3+ traces). */
export function pendingInstructionCount(sessions: SessionSummaryCard[]): number {
  const workspace = currentWorkspace.value
  if (workspace !== null) {
    const wsSessions = sessions.filter(s => (s.workspace ?? '') === workspace)
    return wsSessions.length < 3 ? 0 : workspaceView(workspace, wsSessions).pending.length
  }
  let n = 0
  for (const [ws, g] of groupByWorkspace(sessions)) if (g.length >= 3) n += workspaceView(ws, g).pending.length
  return n
}

export function Instructions({ part }: { part: InstructionsPart }) {
  // The real folder this VS Code window has open (dashboardPanel.ts's 'update' message) — not
  // workspaceFilter, which is the header's freeform repo *search* box and can match any historical
  // repo's sessions, not just the one Apply actually writes to (the extension host resolves
  // targetFile against vscode.workspace.workspaceFolders[0] regardless of what string the webview
  // sends it). A suggestion built from a different repo's sessions isn't just mislabeled, it's not
  // actionable there: Apply would write it into the wrong repo's instruction file.
  //
  // With no open folder the tab groups suggestions by repo instead. In the standalone dashboard
  // (instructionsAcrossWorkspaces) every group can be applied into its own repo; in an extension
  // window with nothing open they're for reference only. Either way the header's Repo filter
  // narrows which groups show.
  const workspace = currentWorkspace.value
  const sessions = filteredSessions.value
  const across = instructionsAcrossWorkspaces()

  const groups = workspace === null
    ? [...groupByWorkspace(sessions)].filter(([, g]) => g.length >= 3).map(([ws]) => ws)
    : []
  const groupKey = groups.join('\0')

  // Request instruction files and applied/dismissed state — for the open folder, or (standalone)
  // for each repo with enough traces to have suggestions, once per repo while the tab is open.
  const requested = useRef(new Set<string>())
  useEffect(() => {
    if (!vscode) return
    const wanted = workspace !== null ? [workspace] : across ? groups.filter(ws => ws !== '') : []
    for (const ws of wanted) {
      if (requested.current.has(ws)) continue
      requested.current.add(ws)
      vscode.postMessage({ type: 'getInstructionFiles', workspace: ws })
      vscode.postMessage({ type: 'getAppliedSuggestions', workspace: ws })
      vscode.postMessage({ type: 'getDismissedSuggestions', workspace: ws })
    }
  }, [workspace, across, groupKey])

  if (workspace !== null) {
    const wsSessions = sessions.filter(s => (s.workspace ?? '') === workspace)
    if (wsSessions.length < 3) {
      const unfiltered = (sessionSummary.value?.sessions ?? []).filter(s => (s.workspace ?? '') === workspace)
      return <InsufficientDataState workspace={workspace} count={wsSessions.length} filtered={unfiltered.length >= 3} />
    }
    const view = workspaceView(workspace, wsSessions)
    if (part === 'files') {
      return (
        <div data-instructions-workspace={workspace}>
          <FileStatusBar files={view.files} />
          <div style="padding:10px 16px;font-size:11px;color:var(--muted)">
            {view.files.length === 0 && (view.loaded
              ? 'No agent with traces in this folder has an instruction file TraceRoost knows how to check. '
              : 'Checking this folder\'s instruction files… ')}
            {view.pending.length} pending suggestion{view.pending.length === 1 ? '' : 's'} · {view.applied.length} applied
          </div>
        </div>
      )
    }
    if (part === 'results' && view.applied.length === 0) return <NothingAppliedYet />
    return (
      <div style="padding:12px 16px">
        <FilterNotice traceCount={wsSessions.length} multiRepo={false} />
        <WorkspaceSuggestions view={view} canApply={true} repoPill={true} show={part === 'results' ? 'applied' : 'pending'} />
        {part === 'suggestions' && view.pending.length === 0 && <DiagnosticsPanel sessions={wsSessions} />}
      </div>
    )
  }

  if (groups.length === 0) {
    const unfiltered = groupByWorkspace(sessionSummary.value?.sessions ?? [])
    const filtered = [...unfiltered.values()].some(g => g.length >= 3)
    return <InsufficientDataState workspace={null} count={sessions.length} filtered={filtered} />
  }

  const byWs = groupByWorkspace(sessions)
  const views = groups.map(ws => workspaceView(ws, byWs.get(ws) ?? []))
  const keep = (v: WorkspaceView) => part === 'files' ? true : part === 'results' ? v.applied.length > 0 : v.pending.length > 0
  const shown = sortViews(views.filter(keep), repoSort.value)
  if (part === 'results' && shown.length === 0) return <NothingAppliedYet />

  return (
    <div style="padding:12px 16px">
      {!across && part !== 'results' && (
        <div style={noteStyle}>
          No repo folder is open in this window, so TraceRoost has nowhere to write instruction
          file changes. Suggestions below (grouped by the repo they came from) are shown for
          reference only and can't be applied. Open a repo folder to get tailored, applicable
          suggestions for it.
        </div>
      )}
      <FilterNotice traceCount={sessions.length} multiRepo={true} />
      {shown.length > 1 && <RepoToolbar workspaces={shown.map(v => v.workspace)} />}
      {shown.map(v => <WorkspaceGroup key={v.workspace} view={v} canApply={across} highlight={shown.length > 1} part={part} />)}
      {part === 'suggestions' && shown.length === 0 && <DiagnosticsPanel sessions={sessions} />}
    </div>
  )
}
