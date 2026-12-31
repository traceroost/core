import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { signal } from '@preact/signals'
import { Fragment, type ComponentChildren } from 'preact'
import {
  filteredSessions, sessionSummary, sessionTimelines, gitOutcomes, burnRateData, sessionSignals,
  focusedSessionId, vscode, ignoredInsightKeys,
  sessionSortKey, sessionSortDir, type SortKey, sessionsPage,
  goToHelp, openTrace,
  getSessionsPagination, rowsThatFit, setFitPageSize, sessionsPageSizeChoice, pageOfSession,
  evidenceSessionIds, evidenceSessionLabel, evidenceSessionPrompt,
  repoInfo, repoDisplayName, repoTooltipName,
  requestGitOutcomesFor, availableWorkspaces, hasAnyWorkspace, logIngestProgress,
  shownTraceColumns, traceColumnLayout, setTraceColumnShown, moveTraceColumn, moveTraceColumnTo, moveTraceColumnNextTo,
  resetTraceColumns, exportOpen,
  setTraceColumnWidth,
} from '../state'
import {
  TRACE_COLUMNS, isDefaultColumnLayout, clampColumnWidth, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, COLUMN_GIVE_WAY, fitColumns,
  type TraceColumnId,
} from '../traceColumns'
import { PageSizeSelect, SessionsPager } from './Settings'
import {
  getAgentColorVar, getAgentSourceLabel, getAgentTagLabel, formatMs, formatCompact, formatSessionTime,
  getConversationColor, formatTraceIdHash, esc, activateOnKey,
} from '../utils'
import { calcSessionCost, oneShotRate, avgEditsPerFile, costSplit } from '../sessionMetrics'
import { fmtUsd } from './Cost'
import { generateInsights, InsightCard, InsightIcon } from './Insights'
import { buildDisplaySummary } from '../utils'
import { Step, StepRow, WfTimeRuler, type StepMark } from './Traces'
import { buildWaterfallAxis, type WaterfallAxis } from '../waterfallAxis'
import { hasEvidence, insightColor, insightShortName, resolveStepIndex } from '../signalEvidence'
import { FlowCanvas } from './Flow'
import { ToolsChart } from './Tools'
import { CHANGE_COLOR } from './SessionCharts'
import { LogIngestionNote } from './IngestionNote'
import { ResultsStrip } from './ResultsStrip'
import { WeekGlanceStrip } from './WeekGlanceStrip'
import { AgentHealthBanner } from './AgentHealth'
import { NoTracesYet } from './GettingStarted'
import { CaptureBadge, CaptureNotice } from './CaptureNotice'
import { TimeSplit } from './TimeSplit'
import { computeBreakdown, slowestSteps } from '../sessionTiming'
import type { SessionSummaryCard, FileOutcome, LoopSignal, LoopSignalType, Insight } from '../types'
import { LOOP_SIGNAL_ICON_TYPE, SignalBadge } from '../signalIcons'
import { formulaFor as catalogFormula, catalogType } from '../signalFormulas'
import { isNonCodeCategory, languageAbbreviation, languageLabel } from '../language'
import { planUsage, showLimitColumn } from '../planUsage'
import { LimitUsedCell, LimitHitBanner, PlanLimitDetail } from './PlanLimits'
import { scrollBehavior } from '../a11y'
import { IconChevron, IconColumns, IconError } from '../icons'

// ── Session detail panel (shown in expanded row) ──────────────────────────────

type Section = 'overview' | 'waterfall' | 'files' | 'flow' | 'tools'

// 'abandoned' displays as "Uncommitted". 'merged' vs 'committed' is a real, verified distinction
// (see gitOutcome.ts's trunk-branch check), not just wording, so each has its own shape
// (OutcomeShape below: a check, a filled dot, a half-filled circle). 'ambiguous'
// has no entry at all — there's nothing meaningful to show for it (a deleted/moved file, or
// classification not applicable), so every consumer below renders blank rather than a "?" badge.
// `description` matches App.tsx's OUTCOME_FILTER_OPTIONS titles exactly (kept in sync by hand,
// same as that map's own comment already notes) — the badge tooltip states the value first (bold
// heading), then what it means, then (where available) the specific per-session reason.
export const OUTCOME_META: Partial<Record<FileOutcome, { color: string; label: string; description: string }>> = {
  merged:    { color: 'var(--tr-merged-text)', label: 'Merged',    description: "Changed files are committed and match the tip of this repo's trunk branch (main/master), per git history." },
  committed: { color: 'var(--tr-committed-text)', label: 'Committed', description: "Changed files are committed, but haven't reached the trunk branch yet (e.g. still on a feature branch), or no trunk branch could be resolved locally." },
  abandoned: { color: 'var(--tr-uncommitted-text)', label: 'Uncommitted', description: "Changed files haven't been committed yet (not necessarily abandoned, may still be in progress)." },
}

// The session's overall git outcome as a drawn shape, not a letter: a check for merged, a filled
// dot for committed, a half-filled circle for uncommitted. Three different silhouettes, so it
// reads without its colour and without a letter that means something else a column away (U was
// both User and Uncommitted). Coloured to match OUTCOME_META / the Outcome filter pills (App.tsx's
// OUTCOME_FILTER_OPTIONS). Renders nothing while the outcome hasn't resolved yet (undefined),
// isn't applicable (null — no repo, no changed files), or is ambiguous (no OUTCOME_META entry)
// rather than reserving space for it.
export function OutcomeShape({ outcome }: { outcome: FileOutcome }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style="display:block">
      {outcome === 'merged' && <path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />}
      {outcome === 'committed' && <circle cx="12" cy="12" r="9" fill="currentColor" />}
      {outcome === 'abandoned' && <>
        <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="3" />
        <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" />
      </>}
    </svg>
  )
}

function GitOutcomeBadge({ sessionId }: { sessionId: string }) {
  const go = gitOutcomes.value[sessionId]
  if (!go) return null
  const meta = OUTCOME_META[go.overall]
  if (!meta) return null
  return (
    <span
      role="img"
      tabIndex={0}
      aria-label={`${meta.label}. ${meta.description}`}
      class="outcome-tile"
      style={`color:${meta.color}`}
      // data-tip-html renders this as markup: go.reason names the repo's trunk branch, and a ref
      // name may contain `<`/`>` — escape it, the one non-static piece here.
      title={`<b>${meta.label}</b>\n${meta.description}\n${esc(go.reason)}`}
      data-tip-html
    ><OutcomeShape outcome={go.overall} /></span>
  )
}

// The Started cell marks only what's unusual about a trace, so a typical row carries no badges:
// "log" when it was read from a log file (no timing or speed data), and a sub-task arrow when the
// agent started it rather than a person. A trace received over OTel and typed by a person (the
// usual case) shows neither.
function LogMarker() {
  return (
    <span
      class="trace-marker"
      role="img"
      tabIndex={0}
      aria-label="Log file: built from conversation logs, with tokens, tool calls and messages but no timing or speed data"
      title={'<b>Log file</b>\nBuilt from conversation logs: tokens, tool calls, messages (no timing or speed data)'}
      data-tip-html
    >Log</span>
  )
}

function SubtaskMarker() {
  return (
    <span
      class="trace-marker-icon"
      role="img"
      tabIndex={0}
      aria-label="Started by the agent: a sub-task it delegated, or a non-interactive API call"
      title={'<b>Started by the agent</b>\nA sub-task the agent delegated, or a non-interactive API call (claude -p)'}
      data-tip-html
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block">
        <path d="M6 4v8a4 4 0 0 0 4 4h9" />
        <path d="m15 12 4 4-4 4" />
      </svg>
    </span>
  )
}

// LOOP_SIGNAL_ICON_TYPE/SignalBadge live in ../signalIcons — shared with
// Insights.tsx's InsightCard so a loop signal draws the same glyph whether it's read off this
// row's Signals column or off the Insights list in this same row's expanded panel.
//
// LOOP_SIGNAL_ICON_TYPE collapses onto a smaller set of pictograms than there are LoopSignalTypes
// (it mirrors the ~9-value wire enum cloud's own Signals column groups by — see signalIcons.tsx),
// so it's fine for picking *which glyph* to draw but not for the tooltip text: several distinct,
// unrelated signal types share a glyph (e.g. hallucinated_import and error_recurrence both draw
// the "retry-loop" icon), and exact_tool_repeat's glyph reads as "Repeated edit" even when the
// repeated tool call was a Read or Bash, not an edit at all. Each LoopSignal instead carries its
// own accurate `patternName` (src/loopDetector.ts's PATTERN_NAMES — the same text Insights.tsx's
// InsightCard already titles itself with), so the tooltip is built from those, not from the
// shared glyph's bucket name.
const MAX_SIGNAL_ICONS = 3

// One glyph per distinct pattern type present (worst-severity/most-frequent first, capped at 3
// then a "+N" overflow pill) rather than a bare tally — matches cloud's own Signals column so the
// same struggle pattern reads the same way in both products.
function SignalsCell({ signals }: { signals: LoopSignal[] }) {
  // Blank, not a dash, when there are none: the same as the Outcome and Plan limit cells.
  if (!signals || signals.length === 0) return null
  const byType = new Map<string, { severity: 'warning' | 'critical'; count: number; patterns: Map<string, number>; signalTypes: Set<LoopSignalType>; triggers: string[] }>()
  for (const s of signals) {
    const iconType = LOOP_SIGNAL_ICON_TYPE[s.type] ?? s.type
    const e = byType.get(iconType) ?? { severity: 'warning' as const, count: 0, patterns: new Map<string, number>(), signalTypes: new Set<LoopSignalType>(), triggers: [] }
    if (s.severity === 'critical') e.severity = 'critical'
    e.count += 1
    e.patterns.set(s.patternName, (e.patterns.get(s.patternName) ?? 0) + 1)
    e.signalTypes.add(s.type)
    if (s.trigger) e.triggers.push(s.trigger)
    byType.set(iconType, e)
  }
  const severityRank = { warning: 0, critical: 1 }
  const types = [...byType.entries()].sort((a, b) =>
    severityRank[b[1].severity] - severityRank[a[1].severity] || b[1].count - a[1].count)
  const shown = types.slice(0, MAX_SIGNAL_ICONS)
  const overflow = types.slice(MAX_SIGNAL_ICONS)
  const labelFor = (e: { patterns: Map<string, number> }) =>
    [...e.patterns.entries()].map(([name, n]) => n > 1 ? `${name} ×${n}` : name).join(' + ')
  // One icon bucket can hold more than one distinct LoopSignalType (e.g. hallucinated_import and
  // error_recurrence both draw the "retry-loop" icon — see LOOP_SIGNAL_ICON_TYPE's comment), so the
  // formula shown is every distinct formula among the signal types actually present, not just one.
  // Uses SIGNAL_FORMULAS' short/tip fields (not the full bullets/caveat — that detail lives in
  // Help.tsx) so the tooltip stays skimmable: what fired, then what to do about it. Bolds both as
  // headings via data-tip-html (App.tsx's tooltip effect renders this as HTML instead of text) —
  // safe because every interpolated piece here is a static label/short/tip string — except the
  // signal's own trigger text, which quotes tool labels and error lines from the session and so
  // goes through esc().
  const formulaFor = (e: { signalTypes: Set<LoopSignalType>; triggers: string[] }) =>
    [...new Set([...e.signalTypes].map(catalogType))]
      .map(t => catalogFormula(t) ? `${catalogFormula(t).short}\n<b>What to do:</b> ${catalogFormula(t).tip}` : undefined)
      .filter(Boolean)
      .join('\n\n')
    + (e.triggers.length > 0 ? `\n\n<b>In this trace:</b> ${e.triggers.map(esc).join('\n')}` : '')
  // Up to MAX_SIGNAL_ICONS, drawn as 18px SignalBadge tiles, large enough to tell apart;
  // anything past the cap becomes a "+N" badge (same tile height/radius) whose tooltip lists the
  // rest. Severity isn't colour alone: a critical tile is solid with the glyph knocked out, a
  // warning tile is a soft tint — same tile, different fill weight.
  const overflowTip = overflow.map(([, e]) => `<b>${labelFor(e)}</b> (${e.severity})\n${formulaFor(e)}`).join('\n\n')
  const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\n+/g, ' ')
  return (
    <span class="sig-cell">
      {shown.map(([type, e]) => {
        const label = labelFor(e)
        return (
          <SignalBadge
            key={type}
            type={type}
            severity={e.severity}
            size="md"
            role="img"
            tabIndex={0}
            aria-label={`${label} (${e.severity}). ${plain(formulaFor(e))}`}
            title={`<b>${label}</b> (${e.severity})\n${formulaFor(e)}`}
            data-tip-html
          />
        )
      })}
      {overflow.length > 0 && (
        <span
          role="img"
          tabIndex={0}
          aria-label={`${overflow.length} more signal${overflow.length === 1 ? '' : 's'}: ${plain(overflowTip)}`}
          title={`<b>+${overflow.length} more:</b>\n\n${overflowTip}`}
          data-tip-html
          class="sig-more"
        >+{overflow.length}</span>
      )}
    </span>
  )
}

// ── The expanded trace's Overview ───────────────────────────────────────────────────────────
// Built around three questions: what did the agent change and did it land, what did it cost, and
// is there anything to do differently next time. Everything else (tokens, cache, timing, language)
// sits behind "More numbers". Each figure appears once: turns, tool calls and changed files are
// the counts on their own tabs, and a loop signal is one card under "What to look at", not a
// list entry and a card.

const OVERVIEW_LABEL = 'font-size:var(--fs-xs);text-transform:uppercase;letter-spacing:.4px;color:var(--muted);margin-bottom:6px'

function NumberTile({ label, title, children, small = false }: { label: string; title?: string; children: ComponentChildren; small?: boolean }) {
  return (
    <div class="overview-tile" title={title} style={`background:var(--card-bg);border:1px solid var(--border);border-radius:4px;padding:${small ? '4px 8px' : '5px 8px'}`}>
      <div style="font-size:var(--fs-xs);color:var(--muted);text-transform:uppercase;letter-spacing:.3px">{label}</div>
      <div style={`font-size:${small ? '12px' : '14px'};font-weight:600;color:var(--fg);display:flex;align-items:center;gap:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`}>{children}</div>
    </div>
  )
}

/** The figures that decide whether a trace was worth it: cost, time, what changed and whether
 *  the change landed. Errors have their own list (ErrorList), with the messages. */
function KeyNumbers({ sess, cost }: { sess: SessionSummaryCard; cost: ReturnType<typeof calcSessionCost> }) {
  const go = gitOutcomes.value[sess.sessionId]
  const meta = go ? OUTCOME_META[go.overall] : undefined
  const unpricedWhy = cost.modelUnknown
    ? `Couldn't be priced: ${sess.model ? `no rates for ${sess.model} in the pricing table` : "the model wasn't recorded"}`
    : 'No cost: this trace recorded no billable tokens'
  const files = sess.filesChangedCount
  return (
    <div data-testid="trace-key-numbers" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;margin-bottom:12px">
      <NumberTile label="Est. cost" title={!cost.modelUnknown && cost.totalUsd > 0 ? undefined : unpricedWhy}>
        {!cost.modelUnknown && cost.totalUsd > 0 ? fmtUsd(cost.totalUsd) : <span style="color:var(--muted)">—</span>}
      </NumberTile>
      <NumberTile label="Duration">{formatMs(sess.durationMs)}</NumberTile>
      {files !== undefined && (
        <NumberTile label="Changes" title={sessionChangesTitle(sess)}>
          {files === 0
            ? <span style="color:var(--muted)">None</span>
            : <>
                {files} file{files === 1 ? '' : 's'}
                {sess.linesAdded !== undefined && sess.linesRemoved !== undefined && (
                  <span style="font-size:11px;font-weight:500">
                    <span style={`color:${CHANGE_COLOR.added}`}>+{formatCompact(sess.linesAdded)}</span>{' '}
                    <span style={`color:${CHANGE_COLOR.removed}`}>−{formatCompact(sess.linesRemoved)}</span>
                  </span>
                )}
              </>}
        </NumberTile>
      )}
      {go && meta && (
        <NumberTile label="Outcome" title={`${meta.description}\n${go.reason}`}>
          <span style={`display:inline-flex;color:${meta.color}`}><OutcomeShape outcome={go.overall} /></span>
          <span style={`color:${meta.color}`}>{meta.label}</span>
        </NumberTile>
      )}
    </div>
  )
}

const LOOK_AT_SHOWN = 3

/** Loop signals and efficiency suggestions as one list, worst first: what to do differently. */
function LookAtList({ insights, sess, timeline, stepNumber, onShowSteps }: {
  insights: Insight[]
  sess: SessionSummaryCard
  timeline: SessionSummaryCard['timeline']
  stepNumber: (i: number) => number | undefined
  onShowSteps: (ins: Insight, focusIndex?: number) => void
}) {
  const [all, setAll] = useState(false)
  if (insights.length === 0) {
    if (sess.turns === 0) return null
    return <div style="margin-bottom:10px;font-size:11px;color:var(--muted)">Nothing to look at: no signals or suggestions for this trace.</div>
  }
  const shown = all ? insights : insights.slice(0, LOOK_AT_SHOWN)
  return (
    <div style="margin-bottom:10px">
      <div style={OVERVIEW_LABEL}>What to look at ({insights.length})</div>
      {shown.map(ins => (
        <InsightCard
          key={ins.title} ins={ins} isIgnored={false} sessions={[sess]} compact
          timeline={timeline} stepNumber={stepNumber} onShowSteps={onShowSteps}
        />
      ))}
      {insights.length > LOOK_AT_SHOWN && (
        <button type="button" class="link-btn" style="font-size:11px" onClick={e => { e.stopPropagation(); setAll(v => !v) }}>
          {all ? 'Show fewer' : `Show ${insights.length - LOOK_AT_SHOWN} more`}
        </button>
      )}
    </div>
  )
}

/** Stays open from one trace to the next once someone opens it. */
const moreNumbersOpen = signal(false)

/** The figures for digging in: tokens, cache, context size, model, language and where the time went. */
function MoreNumbers({ sess, timeline, cacheRate, costUsd }: { sess: SessionSummaryCard; timeline: SessionSummaryCard['timeline']; cacheRate: number; costUsd: number }) {
  const open = moreNumbersOpen.value
  const models = sess.models && sess.models.length > 0 ? sess.models : sess.model ? [sess.model] : []
  // Needs the full timeline, so it appears once the trace's detail has loaded.
  const timing = open ? computeBreakdown(timeline, sess.durationMs) : undefined
  const slow = timing ? slowestSteps(timeline) : []
  return (
    <div>
      <button
        type="button"
        class="link-btn"
        aria-expanded={open}
        style="font-size:11px;text-decoration:none;display:inline-flex;align-items:center;gap:4px"
        onClick={e => { e.stopPropagation(); moreNumbersOpen.value = !open }}
      >
        <IconChevron direction={open ? 'down' : 'right'} size={10} />
        {open ? 'Fewer numbers' : 'More numbers'}
      </button>
      {open && (
        <div style="margin-top:8px">
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;margin-bottom:10px">
            <NumberTile small label="Input tokens" title={sess.turns > 1 ? 'Added up across turns: cache reads count once per turn. Peak context is the most sent in one turn.' : undefined}>{formatCompact(sess.inputTokens)}</NumberTile>
            <NumberTile small label="Output tokens">{formatCompact(sess.outputTokens)}</NumberTile>
            <NumberTile small label="Cache hit">{cacheRate}%</NumberTile>
            {!!sess.peakContextPerTurn && <NumberTile small label="Peak context">{formatCompact(sess.peakContextPerTurn)}</NumberTile>}
            {models.length > 0 && <NumberTile small label={models.length > 1 ? 'Models' : 'Model'} title={models.join(', ')}>{models.join(', ')}</NumberTile>}
            <NumberTile small label="Language" title={sessionLanguageTitle(sess)}>{sessionLanguageText(sess)}</NumberTile>
          </div>
          {(() => {
            const parts = costSplit(sess, costUsd)
            if (parts.length === 0) return null
            return (
              <div data-testid="trace-cost-split" style="margin-bottom:10px">
                <div style={OVERVIEW_LABEL} title={`Each part priced at ${sess.model}'s rates, scaled to add up to the estimated cost`}>Where the cost went</div>
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px">
                  {parts.map(p => (
                    <NumberTile small key={p.key} label={p.label}>
                      {fmtUsd(p.usd)}<span style="font-size:11px;font-weight:500;color:var(--muted)">{Math.round(p.share * 100)}%</span>
                    </NumberTile>
                  ))}
                </div>
              </div>
            )
          })()}
          {timing && (
            <div style="margin-bottom:10px">
              <div style={OVERVIEW_LABEL}>Where the time went</div>
              <TimeSplit timing={timing} />
              {slow.length > 0 && (
                <div style="font-size:11px;color:var(--muted);margin-top:6px">
                  Longest: {slow.map((st, i) => (
                    <span key={st.name}>{i > 0 && ', '}{st.name} <span style="color:var(--fg);font-weight:600">{formatMs(st.ms)}</span></span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** The agent's last written reply: what it says it did, or where it stopped. Needs the loaded
 *  timeline; nothing for a trace whose agent records no reply text. */
function lastReply(timeline: SessionSummaryCard['timeline']): string | undefined {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const t = timeline[i].responseText?.trim()
    if (timeline[i].type === 'llm' && t) return t
  }
  return undefined
}

const ERRORS_SHOWN = 3

/** The trace's errors with their messages, each linking to its step in the waterfall. */
function ErrorList({ sess, timeline, loaded, stepNumber, onShowStep }: {
  sess: SessionSummaryCard
  timeline: SessionSummaryCard['timeline']
  loaded: boolean
  stepNumber: (i: number) => number | undefined
  onShowStep: (timelineIndex: number) => void
}) {
  const [all, setAll] = useState(false)
  const found = timeline.flatMap((e, i) => e.isError ? [{ e, i }] : [])
  const count = Math.max(sess.errors, found.length)
  if (count === 0) return null
  const shown = all ? found : found.slice(0, ERRORS_SHOWN)
  return (
    <div data-testid="trace-errors" style="margin-bottom:10px">
      <div style={OVERVIEW_LABEL}>Errors ({count})</div>
      {!loaded
        ? <div style="font-size:11px;color:var(--muted)">Loading the messages…</div>
        : found.length === 0
          ? <div style="font-size:11px;color:var(--muted)">This agent's records don't say which steps failed.</div>
          : (
            <ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px">
              {shown.map(({ e, i }) => {
                const msg = (e.errorMessage ?? '').trim()
                const n = stepNumber(i)
                return (
                  <li key={i} style="font-size:11px;line-height:1.5;padding:5px 8px;border-left:3px solid var(--error);background:var(--hover);border-radius:4px">
                    <div style="display:flex;gap:8px;align-items:baseline">
                      <span style="font-weight:600;color:var(--fg);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{e.label}</span>
                      {n !== undefined && (
                        <button type="button" class="link-btn" style="font-size:11px;flex-shrink:0" onClick={ev => { ev.stopPropagation(); onShowStep(i) }}>Step {n}</button>
                      )}
                    </div>
                    {msg && <div style="color:var(--muted);white-space:pre-wrap;word-break:break-word">{msg.length > 240 ? msg.slice(0, 240).trimEnd() + '…' : msg}</div>}
                  </li>
                )
              })}
            </ul>
          )}
      {loaded && found.length > ERRORS_SHOWN && (
        <button type="button" class="link-btn" style="font-size:11px;margin-top:4px" onClick={ev => { ev.stopPropagation(); setAll(v => !v) }}>
          {all ? 'Show fewer' : `Show ${found.length - ERRORS_SHOWN} more`}
        </button>
      )}
    </div>
  )
}

/** Files the agent read or searched but didn't change: the context it pulled in. Under the changed
 *  files on the Files tab; the first few, then the rest on request. */
const FILES_READ_SHOWN = 8
function FilesRead({ sess }: { sess: SessionSummaryCard }) {
  const [all, setAll] = useState(false)
  const changed = new Set(sess.filesChanged)
  const read = [...new Set([...(sess.filesRead ?? []), ...(sess.filesSearched ?? [])])].filter(f => !changed.has(f))
  if (read.length === 0) return null
  const shown = all ? read : read.slice(0, FILES_READ_SHOWN)
  const open = (f: string) => vscode?.postMessage({ type: 'openFile', filePath: f })
  return (
    <div data-testid="trace-files-read" style="margin-top:12px">
      <div style={OVERVIEW_LABEL}>Read, not changed ({read.length})</div>
      <div style="display:flex;flex-direction:column;gap:3px">
        {shown.map(f => (
          <div
            key={f}
            style={`display:flex;align-items:center;gap:8px;padding:3px 8px;border-radius:4px;font-size:11px${vscode ? ';cursor:pointer' : ''}`}
            onClick={() => open(f)}
            {...(vscode ? { role: 'button', tabIndex: 0, onKeyDown: activateOnKey(() => open(f)) } : {})}
            title={vscode ? 'Click to open in editor' : f}
          >
            <span style={`font-family:monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;color:${vscode ? 'var(--accent)' : 'var(--muted)'}`}>{f}</span>
          </div>
        ))}
      </div>
      {read.length > FILES_READ_SHOWN && (
        <button type="button" class="link-btn" style="font-size:11px;margin-top:4px" onClick={e => { e.stopPropagation(); setAll(v => !v) }}>
          {all ? 'Show fewer' : `Show ${read.length - FILES_READ_SHOWN} more`}
        </button>
      )}
    </div>
  )
}

type ConversationInfo = { color: string; index: number; total: number; memberIds: string[]; firstPrompt: string }

/** Where this trace sits in a conversation split across several traces, with the traces either side. */
function ConversationNav({ conversation }: { conversation: ConversationInfo }) {
  const prev = conversation.index > 1 ? conversation.memberIds[conversation.index - 2] : undefined
  const next = conversation.index < conversation.total ? conversation.memberIds[conversation.index] : undefined
  return (
    <span data-testid="trace-conversation" style="display:flex;align-items:center;gap:6px;padding:3px 4px;margin-right:4px;font-size:var(--fs-xs);color:var(--muted);white-space:nowrap">
      <span style={`width:8px;height:8px;border-radius:50%;background:${conversation.color};flex-shrink:0`} aria-hidden="true" />
      <span style="text-transform:uppercase;letter-spacing:.3px">Conversation</span>
      <span style="color:var(--fg)">part {conversation.index} of {conversation.total}</span>
      {prev && <button type="button" class="link-btn" onClick={e => { e.stopPropagation(); openTrace(prev) }}>Previous prompt</button>}
      {next && <button type="button" class="link-btn" onClick={e => { e.stopPropagation(); openTrace(next) }}>Next prompt</button>}
    </span>
  )
}

function PromptBlock({ text, label = 'Prompt' }: { text: string; label?: string }) {
  const [expanded, setExpanded] = useState(false)
  const PREVIEW_CHARS = 300
  const truncated = !expanded && text.length > PREVIEW_CHARS
  const display = truncated ? text.slice(0, PREVIEW_CHARS).trimEnd() + '…' : text
  return (
    <div style="margin-bottom:10px">
      <div style="font-size:var(--fs-xs);text-transform:uppercase;letter-spacing:.4px;color:var(--muted);margin-bottom:4px">{label}</div>
      <div style="background:var(--card-bg);border:1px solid var(--border);border-radius:4px;padding:7px 10px;font-size:11px;white-space:pre-wrap;word-break:break-word;line-height:1.5;color:var(--foreground);max-height:200px;overflow-y:auto">
        {display}
      </div>
      {text.length > PREVIEW_CHARS && (
        <button
          onClick={() => setExpanded(e => !e)}
          style="margin-top:4px;font-size:var(--fs-xs);color:var(--vscode-textLink-foreground,#4fc3f7);background:none;border:none;cursor:pointer;padding:0"
        >
          {expanded ? 'Show less' : `Show full ${label === 'Prompt' ? 'prompt' : 'reply'}`}
        </button>
      )}
    </div>
  )
}

// Small copy-to-clipboard icon button: shows a box icon at rest, swaps to a green checkmark
// for a moment after copying (matches the cloud dashboard's trace ID copy affordance).
function CopyIconButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      title={copied ? 'Copied' : label}
      aria-label={copied ? 'Copied' : label}
      onClick={e => {
        e.stopPropagation()
        navigator.clipboard.writeText(value).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        })
      }}
      style={`display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:none;background:transparent;cursor:pointer;flex-shrink:0;color:${copied ? 'var(--vscode-charts-green,#81c784)' : 'var(--muted)'}`}
    >
      {copied ? (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:block">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  )
}

/** "TypeScript", "TypeScript + Python", or "—" for a trace stored before language tracking. */
function sessionLanguageText(sess: SessionSummaryCard): string {
  const primary = languageLabel(sess.language)
  return sess.languageSecondary ? `${primary} + ${languageLabel(sess.languageSecondary)}` : primary
}

function sessionLanguageTitle(sess: SessionSummaryCard): string {
  if (!sess.language) return 'Language not recorded: this trace was stored before language tracking'
  if (sess.language === 'none') return 'No code: files were touched, but none of a recognised kind'
  if (sess.language === 'no_files') return 'No files: no file was read or changed (Codex and Copilot Chat logs record none)'
  if (isNonCodeCategory(sess.language)) {
    const kinds = sess.languageSecondary ? `${languageLabel(sess.language)} and ${languageLabel(sess.languageSecondary)}` : languageLabel(sess.language)
    return `No code: only ${kinds} files were read or changed`
  }
  return sess.languageSecondary
    ? `Primary: ${languageLabel(sess.language)} · Secondary: ${languageLabel(sess.languageSecondary)}`
    : `Language: ${languageLabel(sess.language)}`
}

/** Screen-reader name for the Lang cell, which shows only an abbreviation — the full names. */
function sessionLanguageAriaLabel(sess: SessionSummaryCard): string {
  if (!sess.language) return 'Language: not recorded'
  return `Language: ${sessionLanguageText(sess)}`
}

/** The Changes cell, the same as cloud's Traces table: "—" not recorded, "0" nothing changed,
 *  "3f +120 −40" with +/− in the Analytics chart's added/removed colors, and "3f +? −?" (the
 *  cell's muted color) when the agent's logs record no edit contents — never a misleading +0 −0. */
function SessionChanges({ sess }: { sess: SessionSummaryCard }) {
  if (sess.filesChangedCount === undefined) return <>—</>
  if (sess.filesChangedCount === 0 && !sess.linesAdded && !sess.linesRemoved) return <>0</>
  if (sess.linesAdded === undefined || sess.linesRemoved === undefined) return <>{sess.filesChangedCount}f +? −?</>
  return (
    <>
      {sess.filesChangedCount}f{' '}
      <span style={`color:${CHANGE_COLOR.added}`}>+{formatCompact(sess.linesAdded)}</span>{' '}
      <span style={`color:${CHANGE_COLOR.removed}`}>−{formatCompact(sess.linesRemoved)}</span>
    </>
  )
}

function sessionChangesTitle(sess: SessionSummaryCard): string {
  if (sess.filesChangedCount === undefined) return 'Not recorded: this trace was stored before change-size tracking'
  if (sess.filesChangedCount === 0 && !sess.linesAdded && !sess.linesRemoved) return 'No files changed'
  const files = `${sess.filesChangedCount.toLocaleString('en-US')} file${sess.filesChangedCount === 1 ? '' : 's'} changed`
  return sess.linesAdded !== undefined && sess.linesRemoved !== undefined
    ? `${files} · ${sess.linesAdded.toLocaleString('en-US')} lines added, ${sess.linesRemoved.toLocaleString('en-US')} removed by the agent's own edits`
    : `${files} · line counts unknown: this agent's logs don't record edit contents`
}

// Each insight's evidence steps resolved against the loaded timeline: the timeline positions it
// names (only those the waterfall draws), and its note for each.
interface ResolvedEvidence {
  ins: Insight
  key: string
  name: string
  color: string
  indices: number[]
  notes: Map<number, { note: string; role: 'trigger' | 'context' }>
  range?: { from: number; to: number }
}

const SEVERITY_RANK: Record<Insight['severity'], number> = { 'loop-critical': 0, 'loop-warning': 1, warning: 2, info: 3 }

/** Marked on the waterfall before any signal is picked: only critical loop signals. The rest
 *  (context growth, cache reuse and the other efficiency checks) light up their steps once picked
 *  from the strip above, instead of covering the rows in dots that are hard to tell apart. */
export function marksUnprompted(ins: Pick<Insight, 'severity'>): boolean {
  return ins.severity === 'loop-critical'
}

function resolveEvidence(insights: Insight[], timeline: SessionSummaryCard['timeline'], drawn: Set<number>): ResolvedEvidence[] {
  const out: ResolvedEvidence[] = []
  for (const ins of insights) {
    if (!hasEvidence(ins)) continue
    const notes = new Map<number, { note: string; role: 'trigger' | 'context' }>()
    for (const step of ins.steps ?? []) {
      const i = resolveStepIndex(step, timeline)
      if (i >= 0 && drawn.has(i) && !notes.has(i)) notes.set(i, { note: step.note, role: step.role })
    }
    const range = ins.range && timeline[ins.range.from] && timeline[ins.range.to] ? { from: ins.range.from, to: ins.range.to } : undefined
    if (notes.size === 0 && !range) continue
    out.push({
      ins, key: ins.title, name: insightShortName(ins), color: insightColor(ins),
      indices: [...notes.keys()].sort((a, b) => a - b), notes, range,
    })
  }
  // Most severe first, so the strip above the waterfall reads worst to mildest.
  return out.sort((a, b) => SEVERITY_RANK[a.ins.severity] - SEVERITY_RANK[b.ins.severity])
}

function SessionDetail({ sess, conversation }: { sess: SessionSummaryCard; conversation?: ConversationInfo }) {
  const [section, setSection] = useState<Section>('overview')
  // The signal being inspected in the waterfall (its insight title), and the row to bring into
  // view — `nonce` re-triggers the scroll when the same row is asked for twice.
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [scrollTarget, setScrollTarget] = useState<{ index: number; nonce: number } | null>(null)
  const waterfallRef = useRef<HTMLDivElement>(null)
  const traceIdHash = formatTraceIdHash(sess.traceId || sess.sessionId)
  const repo = sess.workspace ? repoInfo.value[sess.workspace] : null
  const timelines = sessionTimelines.value
  const timeline = timelines[sess.sessionId] ?? sess.timeline ?? []
  const cost = calcSessionCost(sess)
  const cacheRate = sess.inputTokens > 0 ? Math.round(sess.cacheReadTokens / sess.inputTokens * 100) : 0
  const burnRate = burnRateData.value
  const gitOutcome = gitOutcomes.value[sess.sessionId]

  useEffect(() => {
    if (!timelines[sess.sessionId] && vscode) {
      vscode.postMessage({ type: 'loadSessionDetail', sessionId: sess.sessionId })
    }
  }, [sess.sessionId])

  useEffect(() => {
    // undefined = not yet requested; null = requested but not applicable (no repo, no files, etc)
    if (gitOutcomes.value[sess.sessionId] === undefined && sess.filesChanged.length > 0 && vscode) {
      const endTime = sess.startTime && sess.durationMs && !Number.isNaN(Date.parse(sess.startTime))
        ? new Date(new Date(sess.startTime).getTime() + sess.durationMs).toISOString()
        : sess.startTime
      vscode.postMessage({
        type: 'getGitOutcome',
        sessionId: sess.sessionId,
        workspace: sess.workspace,
        filesChanged: sess.filesChanged,
        startTime: sess.startTime,
        endTime,
      })
    }
  }, [sess.sessionId])

  const ignored = ignoredInsightKeys.value
  // The summary card's own timeline is empty for a stored trace; the efficiency checks need the
  // loaded one to find anything — and to name the steps behind what they find.
  const sessForInsights = { ...sess, timeline: timeline.length > 0 ? timeline : sess.timeline, loopSignals: sessionSignals(sess) }
  const summary = buildDisplaySummary([sessForInsights])
  const sessInsights = generateInsights(summary, [sessForInsights]).filter(i => !ignored.has(i.title))

  // A background entry is drawn only when it is a model call with tokens (a Claude prompt
  // suggestion folded into the turn, a BG row); Copilot's untyped child spans stay out.
  const visible = timeline.flatMap((entry, i) =>
    entry.type !== 'background' || (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0) > 0 ? [{ entry, i }] : [])
  const visibleEntries = visible.map(v => v.entry)
  const stepNoByIndex = new Map(visible.map((v, n) => [v.i, n + 1]))
  const stepNumber = (i: number) => stepNoByIndex.get(i)
  const evidence = resolveEvidence(sessInsights, timeline, new Set(stepNoByIndex.keys()))
  const focused = focusKey ? evidence.find(e => e.key === focusKey) : undefined
  const unprompted = evidence.filter(e => marksUnprompted(e.ins))

  // One step in the waterfall, with no signal picked: an error's own row.
  function showStep(index: number) {
    setSection('waterfall')
    setFocusKey(null)
    setScrollTarget({ index, nonce: Date.now() })
  }

  function showSteps(ins: Insight, focusIndex?: number) {
    const ev = evidence.find(e => e.key === ins.title)
    if (!ev) return
    setSection('waterfall')
    setFocusKey(ev.key)
    const index = focusIndex ?? ev.indices[0] ?? ev.range?.from
    if (index !== undefined) setScrollTarget({ index, nonce: Date.now() })
  }

  // Brings the target row into view and flashes it, once the waterfall has rendered it.
  useLayoutEffect(() => {
    if (section !== 'waterfall' || !scrollTarget) return
    const row = waterfallRef.current?.querySelector<HTMLElement>(`[data-tl-index="${scrollTarget.index}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center', behavior: 'smooth' })
    row.classList.remove('wf-ev-flash')
    void row.offsetWidth
    row.classList.add('wf-ev-flash')
  }, [scrollTarget, section, visible.length])

  // Every row's part in the evidence. Without a focused signal, a row lists every signal it is
  // evidence for when opened, but carries a dot only for the critical ones (marksUnprompted); with
  // one focused, its steps are lit and everything else steps back.
  const markFor = (i: number, stepNo: number): StepMark | undefined => {
    if (focused) {
      const n = focused.notes.get(i)
      if (n) return { state: 'focused', stepNo, color: focused.color, notes: [{ name: focused.name, note: n.note, color: focused.color, role: n.role }] }
      if (focused.range && i >= focused.range.from && i <= focused.range.to) {
        return { state: 'range', stepNo, color: focused.color, notes: [] }
      }
      return { state: 'dimmed', stepNo, color: focused.color, notes: [] }
    }
    const notes = evidence.flatMap(e => {
      const n = e.notes.get(i)
      return n ? [{ name: e.name, note: n.note, color: e.color, role: n.role }] : []
    })
    if (notes.length === 0) return undefined
    const dots = unprompted.filter(e => e.notes.has(i)).map(e => e.color)
    return { state: 'marked', stepNo, color: dots[0] ?? notes[0].color, notes, dots }
  }

  // Prev/next walk the focused signal's steps from wherever the last jump landed.
  const cursor = focused && scrollTarget ? focused.indices.indexOf(scrollTarget.index) : -1
  const jump = (delta: number) => {
    if (!focused || focused.indices.length === 0) return
    const at = cursor < 0 ? (delta > 0 ? -1 : focused.indices.length) : cursor
    const next = Math.min(Math.max(at + delta, 0), focused.indices.length - 1)
    setScrollTarget({ index: focused.indices[next], nonce: Date.now() })
  }

  const sessionStartMs = sess.startTime ? new Date(sess.startTime).getTime() : 0
  let sessionDur = sess.durationMs || 1

  const steps: Step[] = visibleEntries.map(entry => {
    const entryStart = entry.timestamp ? new Date(entry.timestamp).getTime() : 0
    const offset = sessionStartMs > 0 && entryStart > 0 ? entryStart - sessionStartMs : 0
    return { entry, offsetMs: Math.max(offset, 0), durationMs: entry.durationMs || 0 }
  })
  if (steps.length > 0) {
    const maxEnd = Math.max(...steps.map(s => s.offsetMs + s.durationMs))
    if (maxEnd > sessionDur) sessionDur = maxEnd
  }
  if (sessionDur <= 0) sessionDur = 1
  const axis = buildWaterfallAxis(steps, sessionDur)

  const tabIdBase = `trace-${sess.sessionId}`
  const sections: Section[] = ['overview', 'waterfall', 'flow', 'tools', 'files']
  // Arrow keys move between the sub-tabs (WAI-ARIA tabs pattern, automatic activation).
  function onTabKey(e: KeyboardEvent) {
    const i = sections.indexOf(section)
    const next = e.key === 'ArrowRight' ? sections[(i + 1) % sections.length]
      : e.key === 'ArrowLeft' ? sections[(i - 1 + sections.length) % sections.length]
      : e.key === 'Home' ? sections[0] : e.key === 'End' ? sections[sections.length - 1] : null
    if (!next) return
    e.preventDefault()
    setSection(next)
    document.getElementById(`${tabIdBase}-tab-${next}`)?.focus()
  }
  const navBtn = (s: Section, label: string) => (
    <button
      type="button"
      role="tab"
      id={`${tabIdBase}-tab-${s}`}
      aria-selected={section === s}
      aria-controls={`${tabIdBase}-panel`}
      tabIndex={section === s ? 0 : -1}
      onKeyDown={onTabKey}
      onClick={e => { e.stopPropagation(); setSection(s) }}
      style={[
        'padding:3px 10px;font-size:11px;cursor:pointer;border:none;border-bottom:2px solid transparent;background:transparent;',
        section === s ? 'color:var(--fg);border-bottom-color:var(--accent);font-weight:600' : 'color:var(--muted)',
      ].join('')}
    >{label}</button>
  )

  return (
    <div style="border-top:1px solid var(--border)" onClick={e => e.stopPropagation()}>
      <LimitHitBanner sessionId={sess.sessionId} />
      <PlanLimitDetail sessionId={sess.sessionId} />
      {/* Identity line (Trace ID, Repo) on top, section tabs on their own line beneath it. */}
      <div style="display:flex;align-items:center;gap:0;padding:2px 8px 0;background:var(--vscode-editorWidget-background,var(--bg));overflow-x:auto">
        <span
          style="display:flex;align-items:center;gap:5px;padding:3px 4px;margin-right:4px;font-size:var(--fs-xs);color:var(--muted);white-space:nowrap"
        >
          <span style="text-transform:uppercase;letter-spacing:.3px">Trace ID</span>
          <span style="font-family:monospace;color:var(--fg)">{traceIdHash}</span>
          <CopyIconButton value={traceIdHash} label="Copy trace ID" />
        </span>
        {sess.workspace && (
          <span
            style="display:flex;align-items:center;gap:5px;padding:3px 4px;margin-right:4px;font-size:var(--fs-xs);color:var(--muted);white-space:nowrap"
            title={`${repoTooltipName(sess.workspace, repoInfo.value)}\nLocal: ${sess.workspace}`}
          >
            <span style="text-transform:uppercase;letter-spacing:.3px">Repo (ID)</span>
            {/* With a hash, the copy button sits inside its parentheses and copies the full hash;
                with none (core edition, or not a keyable repo), it follows the name and copies that. */}
            {repo?.hash
              ? <span style="display:inline-flex;align-items:center;font-family:monospace;color:var(--fg)">
                  {repo.name}&nbsp;({repo.hash.slice(0, 4)}…<CopyIconButton value={repo.hash} label="Copy repo hash" />)
                </span>
              : <>
                  <span style="font-family:monospace;color:var(--fg)">{repoDisplayName(sess.workspace, repoInfo.value)}</span>
                  <CopyIconButton value={repoDisplayName(sess.workspace, repoInfo.value)} label="Copy repo name" />
                </>
            }
          </span>
        )}
        {conversation && <ConversationNav conversation={conversation} />}
      </div>
      <div role="tablist" aria-label="Trace detail" style="display:flex;align-items:center;gap:0;padding:0 8px;border-bottom:1px solid var(--border);background:var(--vscode-editorWidget-background,var(--bg));overflow-x:auto">
        {navBtn('overview', 'Overview')}
        {navBtn('waterfall', `Waterfall${visibleEntries.length > 0 ? ' (' + visibleEntries.length + ')' : ''}`)}
        {navBtn('flow', `Flow${sess.totalLlmCalls > 0 ? ' (' + sess.totalLlmCalls + ')' : ''}`)}
        {navBtn('tools', `Tools${sess.totalToolCalls > 0 ? ' (' + sess.totalToolCalls + ')' : ''}`)}
        {navBtn('files', `Files${sess.filesChanged.length > 0 ? ' (' + sess.filesChanged.length + ')' : ''}`)}
      </div>

      <div style="padding:12px 14px" role="tabpanel" id={`${tabIdBase}-panel`} aria-labelledby={`${tabIdBase}-tab-${section}`}>

        {section === 'overview' && (
          <div>
            <CaptureNotice sess={sess} />
            {sess.dataSource === 'log' && (() => {
              const isCopilot = sess.source === 'copilot'
              const isOpenCode = sess.source === 'opencode'
              const isCursor = sess.source === 'cursor'
              // Pre-~Feb 2026 Copilot Chat sessions (.json snapshot format): VS Code did not
              // record token counts at all — outputTokens=0 with turns>0 is the fingerprint.
              if (isCopilot && sess.outputTokens === 0 && sess.turns > 0) {
                return (
                  <div style="margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid var(--vscode-editorWarning-foreground,#cca700);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
                    <span style="color:var(--vscode-editorWarning-foreground,#cca700);font-weight:600">Log-only trace: no token data</span>
                    {'. '}
                    VS Code Copilot Chat did not record token counts in this era. Token counts and cost estimates are unavailable and cannot be recovered.
                  </div>
                )
              }
              if (isOpenCode) {
                return (
                  <div style="margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid var(--vscode-editorInfo-foreground,#4fc3f7);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
                    <span style="color:var(--vscode-editorInfo-foreground,#4fc3f7);font-weight:600">OpenCode SQLite trace</span>
                    {'. '}
                    Token counts, tools, and files sourced from OpenCode&apos;s local database. OTel traces and TTFT are not available for OpenCode.
                  </div>
                )
              }
              if (isCursor) {
                // Real, confirmed gaps in cursor-agent's local transcript format (no OTEL export
                // exists for it to fall back to, unlike Claude Code/Codex/Copilot) — see
                // ARCHITECTURE.md §4 "Cursor CLI — transcript log". Cost/token/model are honestly zero/unknown
                // here, never a guessed number.
                return (
                  <div style="margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid var(--vscode-editorInfo-foreground,#4fc3f7);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
                    <span style="color:var(--vscode-editorInfo-foreground,#4fc3f7);font-weight:600">Cursor CLI trace</span>
                    {'. '}
                    Token counts, cost, and model name aren&apos;t recorded anywhere on disk by cursor-agent, so they show as unpriced/unknown here rather than a guess. Session start/end times fall back to the transcript file&apos;s own timestamps. There is no OTel path for Cursor CLI to enable instead.
                  </div>
                )
              }
              const missingTokens = isCopilot && sess.inputTokens === 0
              const parts: string[] = ['traces & TTFT']
              if (missingTokens) parts.push('input tokens & cache stats')
              if (isCopilot) parts.push('tool details')
              return (
                <div style="margin-bottom:10px;padding:7px 10px;border-radius:4px;border-left:3px solid var(--vscode-editorWarning-foreground,#cca700);background:var(--hover);font-size:11px;color:var(--muted);line-height:1.5">
                  <span style="color:var(--vscode-editorWarning-foreground,#cca700);font-weight:600">Log-only trace</span>
                  {': '}
                  {parts.join(', ')} not available from local logs.{' '}
                  <button type="button" class="link-btn" onClick={() => goToHelp('help-config')}>
                    Enable OTel ingestion
                  </button>{' '}for full telemetry.
                </div>
              )
            })()}

            {sess.userRequest
              ? <PromptBlock text={sess.userRequest} />
              : sess.turns === 0
                ? <div style="margin-bottom:10px;font-size:11px;color:var(--muted);font-style:italic">Waiting for first turn…</div>
                : <div style="margin-bottom:10px;font-size:11px;color:var(--muted)">Prompt not captured for this trace</div>
            }

            {(() => {
              const reply = lastReply(timeline)
              return reply ? <PromptBlock text={reply} label="Agent's last reply" /> : null
            })()}

            <KeyNumbers sess={sess} cost={cost} />

            <ErrorList
              sess={sess} timeline={timeline} loaded={timelines[sess.sessionId] !== undefined || timeline.length > 0 || !vscode}
              stepNumber={stepNumber} onShowStep={showStep}
            />

            {burnRate && burnRate.sessionId === sess.sessionId && (
              <div style="margin-bottom:10px;padding:6px 10px;border-radius:4px;border-left:3px solid #56D364;background:var(--hover);font-size:11px">
                <span style="color:var(--vscode-charts-green, #56D364);font-weight:600">{formatCompact(Math.round(burnRate.burnRate.tokensPerMinute))} tok/min</span>
                {burnRate.burnRate.costPerHour > 0.001 && <span style="color:var(--muted);margin-left:8px">~{fmtUsd(burnRate.burnRate.costPerHour)}/hr</span>}
                {burnRate.projection && <span style="color:var(--muted);margin-left:8px">{burnRate.projection.contextFillPct.toFixed(0)}% context used</span>}
              </div>
            )}

            <LookAtList
              insights={sessInsights} sess={sess} timeline={timeline}
              stepNumber={stepNumber} onShowSteps={showSteps}
            />

            <MoreNumbers sess={sess} timeline={timeline} cacheRate={cacheRate} costUsd={!cost.modelUnknown ? cost.totalUsd : 0} />

          </div>
        )}

        {section === 'waterfall' && (
          <div>
            {steps.length === 0
              ? (timelines[sess.sessionId] !== undefined
                  ? (
                    <div class="empty-state" style="padding:12px 0">
                      No span data for this trace
                      {sess.dataSource === 'log' && <LogIngestionNote feature="trace" />}
                    </div>
                  )
                  : <div class="empty-state" style="padding:12px 0">Loading…</div>)
              : (
                <>
                  {evidence.length > 0 && (
                    <WaterfallEvidenceBar
                      evidence={evidence}
                      anyMarked={unprompted.length > 0}
                      focused={focused}
                      cursor={cursor}
                      stepNumber={stepNumber}
                      onFocus={ev => {
                        if (focused?.key === ev.key) { setFocusKey(null); return }
                        setFocusKey(ev.key)
                        const index = ev.indices[0] ?? ev.range?.from
                        if (index !== undefined) setScrollTarget({ index, nonce: Date.now() })
                      }}
                      onJump={jump}
                      onClear={() => setFocusKey(null)}
                    />
                  )}
                  <div class="waterfall" ref={waterfallRef}>
                    <WfTimeRuler axis={axis} />
                    {evidence.length > 0 && (
                      <EvidenceTrack
                        evidence={focused ? [focused] : unprompted}
                        steps={steps}
                        visible={visible}
                        axis={axis}
                        onPick={i => setScrollTarget({ index: i, nonce: Date.now() })}
                      />
                    )}
                    {steps.map((step, si) => (
                      <StepRow
                        key={step.entry.spanId + si}
                        step={step}
                        idx={si}
                        sessIdx={0}
                        axis={axis}
                        sessionModel={sess.model ?? ''}
                        tlIndex={visible[si].i}
                        mark={markFor(visible[si].i, si + 1)}
                      />
                    ))}
                  </div>
                </>
              )
            }
          </div>
        )}

        {section === 'flow' && (
          <FlowCanvas sess={sess} height={420} />
        )}

        {section === 'tools' && (
          <ToolsChart sessions={[sess]} />
        )}

        {section === 'files' && (
          <div>
            {sess.filesChanged.length === 0
              ? (
                <div class="empty-state" style="padding:12px 0">
                  No files modified
                  {sess.dataSource === 'log' && <LogIngestionNote feature="file change" />}
                </div>
              )
              : (
                <div style="display:flex;flex-direction:column;gap:3px">
                  {sess.oneShotStats && sess.oneShotStats.filesConsidered > 0 && (() => {
                    const rate = oneShotRate(sess.oneShotStats)
                    const avg = avgEditsPerFile(sess.oneShotStats)
                    return (
                      <div
                        data-tip="Counts edit passes per file: a file edited once is 'one-shot', edited again is a retry. This is a proxy for correction effort, not a signal that the code actually worked."
                        style="display:flex;align-items:center;gap:6px;padding:5px 8px;margin-bottom:2px;font-size:11px;color:var(--muted);cursor:help"
                      >
                        <span>
                          {rate === null
                            ? `Not enough edited files for a one-shot rate (${sess.oneShotStats.filesConsidered} considered)`
                            : `${Math.round(rate * 100)}% one-shot (${sess.oneShotStats.oneShotFiles}/${sess.oneShotStats.filesConsidered} files, avg ${avg?.toFixed(1)} edit passes/file)`}
                        </span>
                      </div>
                    )
                  })()}
                  {gitOutcome && OUTCOME_META[gitOutcome.overall] && (
                    <div
                      data-tip={`<b>Estimated from local git history</b>\nCompares each file's content right before this trace against its content now. Not available without a local git repo, and doesn't cover files git can't see (e.g. gitignored).`}
                      data-tip-html
                      style={`display:flex;align-items:center;gap:6px;padding:5px 8px;margin-bottom:2px;font-size:11px;color:${OUTCOME_META[gitOutcome.overall]!.color};cursor:help`}
                    >
                      <OutcomeShape outcome={gitOutcome.overall} />
                      <span>{gitOutcome.reason}</span>
                    </div>
                  )}
                  {sess.filesChanged.map(f => {
                    const fileOutcome = gitOutcome?.files[f]
                    const meta = fileOutcome ? OUTCOME_META[fileOutcome] : null
                    return (
                      <div
                        key={f}
                        style={`display:flex;align-items:center;gap:8px;padding:4px 8px;background:var(--hover);border-radius:4px;font-size:11px${vscode ? ';cursor:pointer' : ''}`}
                        onClick={() => vscode?.postMessage({ type: 'openFile', filePath: f })}
                        {...(vscode ? { role: 'button', tabIndex: 0, onKeyDown: activateOnKey(() => vscode?.postMessage({ type: 'openFile', filePath: f })) } : {})}
                        title={vscode ? 'Click to open in editor' : f}
                      >
                        <span style="color:var(--vscode-charts-green,#81c784);font-size:var(--fs-xs);flex-shrink:0">M</span>
                        <span style={`font-family:monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1${vscode ? ';color:var(--accent)' : ''}`}>{f}</span>
                        {meta && (
                          <span style={`display:inline-flex;align-items:center;gap:4px;color:${meta.color};font-size:var(--fs-xs);flex-shrink:0`} title={`<b>${meta.label}</b>\n${meta.description}`} data-tip-html><OutcomeShape outcome={fileOutcome!} /> {meta.label}</span>
                        )}
                      </div>
                    )
                  })}
                  {sess.filesChangedNote && (
                    <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:3px">{sess.filesChangedNote}</div>
                  )}
                </div>
              )
            }
            <FilesRead sess={sess} />
          </div>
        )}

      </div>
    </div>
  )
}

// A thin track under the time ruler with a tick at each evidence step's moment, in its signal's
// color, so a burst of retries reads as a cluster and a slow drift as a spread — the time-axis
// view of what the row dots show row by row. Only the focused signal's ticks while one is chosen.
function EvidenceTrack({ evidence, steps, visible, axis, onPick }: {
  evidence: ResolvedEvidence[]
  steps: Step[]
  visible: Array<{ i: number }>
  axis: WaterfallAxis
  onPick: (timelineIndex: number) => void
}) {
  const rowOf = new Map(visible.map((v, n) => [v.i, n]))
  const ticks = evidence.flatMap(ev => ev.indices.flatMap(i => {
    const row = rowOf.get(i)
    if (row === undefined) return []
    const left = axis.x(steps[row].offsetMs)
    const n = ev.notes.get(i)
    return [{ i, left, color: ev.color, tip: `Step ${row + 1} · ${ev.name}${n ? ': ' + n.note : ''}` }]
  }))
  if (ticks.length === 0) return null
  return (
    <div class="wf-ev-track" aria-label="When each evidence step happened">
      <span class="wf-ev-track-pad" />
      <div class="wf-ev-track-area">
        {ticks.map((t, k) => (
          <button
            key={k}
            class="wf-ev-tick"
            style={`left:${t.left.toFixed(2)}%;background:${t.color}`}
            title={t.tip}
            onClick={e => { e.stopPropagation(); onPick(t.i) }}
          />
        ))}
      </div>
      <span class="wf-ev-track-info" />
    </div>
  )
}

// The strip above a trace's waterfall: one chip per insight that names steps in it. Choosing one
// lights its steps and dims the rest; the banner under the chips says why it fired and walks its
// steps one at a time.
function WaterfallEvidenceBar({ evidence, anyMarked, focused, cursor, stepNumber, onFocus, onJump, onClear }: {
  evidence: ResolvedEvidence[]
  /** Whether any row carries a dot before a signal is picked (a critical one is present). */
  anyMarked: boolean
  focused: ResolvedEvidence | undefined
  cursor: number
  stepNumber: (i: number) => number | undefined
  onFocus: (ev: ResolvedEvidence) => void
  onJump: (delta: number) => void
  onClear: () => void
}) {
  const rangeFrom = focused?.range ? stepNumber(focused.range.from) : undefined
  const rangeTo = focused?.range ? stepNumber(focused.range.to) : undefined
  return (
    <div class="wf-ev-panel">
      <div class="wf-ev-bar">
        <span class="wf-ev-bar-label">Signal evidence</span>
        {evidence.map(ev => (
          <button
            key={ev.key}
            class={'wf-ev-chip' + (focused?.key === ev.key ? ' active' : '')}
            style={'--ev-color:' + ev.color}
            title={ev.ins.trigger ?? ev.name}
            aria-pressed={focused?.key === ev.key}
            onClick={e => { e.stopPropagation(); onFocus(ev) }}
          >
            <span class="wf-ev-chip-icon"><InsightIcon ins={ev.ins} size="sm" /></span>
            {ev.name}
            <span class="wf-ev-chip-count">{ev.indices.length}</span>
          </button>
        ))}
      </div>
      {focused
        ? (
          <div class="wf-ev-banner" style={'--ev-color:' + focused.color}>
            <div class="wf-ev-banner-text">
              <b>{focused.name}</b>
              {focused.ins.trigger && <>: {focused.ins.trigger}</>}
              {rangeFrom !== undefined && rangeTo !== undefined && focused.range && (
                <> Steps {rangeFrom}–{rangeTo} are {focused.ins.range?.note} (shaded).</>
              )}
            </div>
            <div class="wf-ev-nav">
              {focused.indices.length > 0 && (
                <>
                  <button onClick={e => { e.stopPropagation(); onJump(-1) }} disabled={cursor === 0} aria-label="Previous step">‹</button>
                  <span>{cursor >= 0 ? `${cursor + 1} of ${focused.indices.length}` : `${focused.indices.length} step${focused.indices.length === 1 ? '' : 's'}`}</span>
                  <button onClick={e => { e.stopPropagation(); onJump(1) }} disabled={cursor === focused.indices.length - 1} aria-label="Next step">›</button>
                </>
              )}
              <button class="wf-ev-clear" onClick={e => { e.stopPropagation(); onClear() }}>Clear</button>
            </div>
          </div>
        )
        : <div class="wf-ev-hint">{anyMarked
          ? 'Dots mark the steps behind critical signals. Pick any signal to light up its steps.'
          : 'Pick a signal to light up its steps.'}</div>}
    </div>
  )
}

// A log file can now split into several session cards when a large idle gap separates two real
// conversations within it (see splitLinesOnPromptGaps in logReader.ts) — those cards share a
// conversationId. Builds a per-sessionId lookup (color + "part X of Y") for every session that
// still has 2+ siblings visible in the given list, so the Sessions table can color-code and label
// rows that are really one conversation split across multiple cards. Computed over the full
// filtered list (not just the current page) so a group's color/labels stay consistent regardless
// of which page a sibling happens to land on; a sibling hidden by an active filter just means that
// group won't be colored at all here (nothing misleading — no "phantom" sibling implied).
function buildConversationInfo(sessions: SessionSummaryCard[]): Map<string, { color: string; index: number; total: number; memberIds: string[]; firstPrompt: string }> {
  const byConversation = new Map<string, SessionSummaryCard[]>()
  for (const s of sessions) {
    if (!s.conversationId) continue
    const group = byConversation.get(s.conversationId)
    if (group) group.push(s)
    else byConversation.set(s.conversationId, [s])
  }
  const info = new Map<string, { color: string; index: number; total: number; memberIds: string[]; firstPrompt: string }>()
  for (const [conversationId, members] of byConversation) {
    if (members.length < 2) continue
    const color = getConversationColor(conversationId)
    const ordered = [...members].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
    const memberIds = ordered.map(m => m.sessionId)
    const firstPrompt = ordered[0].userRequest ?? ''
    ordered.forEach((m, i) => info.set(m.sessionId, { color, index: i + 1, total: ordered.length, memberIds, firstPrompt }))
  }
  return info
}

// Whether evidenceSessionIds is currently isolated to exactly this conversation's members — used
// to render the active marker as "you are here" and to make clicking it again a toggle-off,
// rather than the only way out being the filter banner's separate "×" elsewhere on the page.
function isSameIdSet(current: Set<string> | null, ids: string[]): boolean {
  return current !== null && current.size === ids.length && ids.every(id => current.has(id))
}

// The conversation column's header icon: two parts joined by a dashed line, i.e. one conversation
// split into rows by a long gap. The viewBox is cropped to the glyph so it is narrower than the
// column and the column doesn't grow. Same drawing as cloud's traces-table.tsx; the row markers
// below it are dots in the same colors.
function ConversationGlyph() {
  return (
    <svg viewBox="3.5 0 5 12" width="5" height="12" aria-hidden="true" style="display:block;margin:0 auto">
      <circle cx="6" cy="2.25" r="1.75" fill="currentColor" />
      <circle cx="6" cy="9.75" r="1.75" fill="currentColor" />
      <path d="M6 4.6v.5M6 6.75v.5" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round" />
    </svg>
  )
}

// ── Table row ─────────────────────────────────────────────────────────────────

// The prompt cell truncates in JS to this many characters, rather than leaving it to CSS
// ellipsis alone, so the trailing "(<trace id>)" always survives intact — CSS text-overflow would
// otherwise just as happily cut the id off mid-character as the prompt text. Not a measured
// number, same honesty standard as every other threshold in this project — enough to fill a wide
// Prompt column; CSS ellipsis trims the rest on a narrow one.
const PROMPT_PREVIEW_CHARS = 140

// ── Traces table cells ────────────────────────────────────────────────────────

/** Cell and header padding share one value per column, so a header's text starts (or, for a
 *  number column, ends) exactly where its cells' text does. */
const TEXT_PAD_X = '2px'
const cellPad = (numeric: boolean, y: string) => numeric ? `padding:${y} 8px ${y} 6px` : `padding:${y} ${TEXT_PAD_X}`
const SIGNALS_PAD_LEFT = '4px'

/** Each column's fixed width; Prompt (null) takes the table's spare width, at least 240px. */
const COLUMN_WIDTH: Record<TraceColumnId, number | null> = {
  agent: 84, started: 216, prompt: null, signals: 92, cost: 72, limit: 76, tokens: 62, turns: 72,
  duration: 70, outcome: 40, model: 110, repo: 120, language: 64, changes: 84,
}

/** One data cell of a trace row. Number columns are right-aligned with tabular figures so the
 *  digits line up down the column; everything else reads left to right. */
function TraceCell({ id, sess, columns, cost, color, agentName, agentTag, prompt }: {
  id: TraceColumnId; sess: SessionSummaryCard; columns: readonly TraceColumnId[]
  cost: ReturnType<typeof calcSessionCost>; color: string; agentName: string; agentTag: string; prompt: string
}) {
  const num = `${cellPad(true, '4px')};text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--fs-xs);font-variant-numeric:tabular-nums`
  const text = cellPad(false, '4px')
  switch (id) {
    case 'agent':
      // Its short name on a tag tinted in its colour (agentColors.ts).
      return (
        <td style={`${text};white-space:nowrap;overflow:hidden`}>
          <span class="agent-tag" style={`--agent-tag-color:${color}`} title={agentTag !== agentName ? agentName : undefined}>{agentTag}</span>
        </td>
      )
    case 'started':
      // Started, then only the markers that set this trace apart: read from a log file, started
      // by the agent, or partially captured.
      return (
        <td style={`${text};white-space:nowrap;overflow:hidden`}>
          <span class="trace-started">
            <span style="font-size:var(--fs-xs);color:var(--muted);font-variant-numeric:tabular-nums">{formatSessionTime(sess)}</span>
            {sess.dataSource === 'log' && <LogMarker />}
            {(sess.initiator === 'agent' || sess.initiator === 'api') && <SubtaskMarker />}
            <CaptureBadge sess={sess} />
            {/* The Turns column carries the error count when it's showing; otherwise it shows here. */}
            {sess.errors > 0 && !columns.includes('turns') && (
              <span
                class="trace-marker-icon trace-errors"
                role="img"
                tabIndex={0}
                aria-label={`${sess.errors} error${sess.errors === 1 ? '' : 's'}`}
                title={`${sess.errors} error${sess.errors === 1 ? '' : 's'}`}
              ><IconError size={11} />{sess.errors}</span>
            )}
          </span>
        </td>
      )
    case 'model':
      return (
        <td style={`${text};white-space:nowrap;font-size:var(--fs-xs);color:var(--muted);overflow:hidden;text-overflow:ellipsis`} title={sess.models && sess.models.length > 1 ? sess.models.join(', ') : sess.model || undefined}>
          {sess.model || '—'}
          {(sess.models?.length ?? 0) > 1 && (
            <span
              style="margin-left:4px;padding:0 4px;border-radius:3px;background:var(--hover);color:var(--muted);font-size:var(--fs-xs);vertical-align:middle"
            >+{sess.models!.length - 1}</span>
          )}
        </td>
      )
    case 'language':
      // The primary's short form (LANGUAGE_ABBREVIATIONS: "TS", "Py"), since this is a compact
      // cell; the full names stay in the title and aria-label. The "+1" badge's own title names
      // both full languages.
      return (
        <td class="trace-language" style={`${text};white-space:nowrap;font-size:var(--fs-xs);color:var(--muted);overflow:hidden;text-overflow:ellipsis`} title={sessionLanguageTitle(sess)} aria-label={sessionLanguageAriaLabel(sess)}>
          {languageAbbreviation(sess.language)}
          {sess.languageSecondary && (
            <span
              class="trace-language-secondary"
              title={`Primary: ${languageLabel(sess.language)} · Secondary: ${languageLabel(sess.languageSecondary)}`}
              style="margin-left:4px;padding:0 4px;border-radius:3px;background:var(--hover);color:var(--muted);font-size:var(--fs-xs);vertical-align:middle"
            >+1</span>
          )}
        </td>
      )
    case 'changes':
      // Agent-authored change size (src/editStats.ts), not git stats.
      return (
        <td class="trace-changes" style={`${text};white-space:nowrap;font-size:var(--fs-xs);color:var(--muted);overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums`} title={sessionChangesTitle(sess)}>
          <SessionChanges sess={sess} />
        </td>
      )
    case 'prompt':
      // The column people read: it takes the table's spare width at the normal text size.
      // max-width:0 lets it shrink to its column instead of widening the table.
      return (
        // Pinned: it stays at the table's left edge while a narrow window scrolls the rest sideways,
        // so the row being read is always named. --pin-bg (set on the row) keeps a focused row's tint.
        <td style={`${text};overflow:hidden;max-width:0;${PIN_STYLE};z-index:1;background:var(--pin-bg,var(--bg))`}>
          {prompt
            ? <span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-sm)" title={prompt}>
                <span style="color:var(--fg)">
                  {prompt.length > PROMPT_PREVIEW_CHARS ? prompt.slice(0, PROMPT_PREVIEW_CHARS).trimEnd() + '…' : prompt}
                </span>
                <span style="font-family:monospace;color:var(--muted)"> ({formatTraceIdHash(sess.traceId || sess.sessionId).slice(0, 8)})</span>
              </span>
            : sess.turns === 0
              ? <span style="color:var(--muted);font-size:11px">…</span>
              : <span style="color:var(--muted);font-size:11px">—</span>
          }
        </td>
      )
    case 'repo':
      return (
        <td
          style={`${text};font-size:var(--fs-xs);color:var(--muted)`}
          title={sess.workspace ? `${repoTooltipName(sess.workspace, repoInfo.value)}\nLocal: ${sess.workspace}` : undefined}
        >
          <span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
            {sess.workspace ? repoDisplayName(sess.workspace, repoInfo.value) : '—'}
          </span>
        </td>
      )
    case 'outcome':
      // Git outcome: its own column so the shape (GitOutcomeBadge) always lines up under the
      // header instead of riding along inside the Repo cell.
      return (
        <td style={`padding:4px ${TEXT_PAD_X};text-align:left;overflow:hidden`}>
          <GitOutcomeBadge sessionId={sess.sessionId} />
        </td>
      )
    case 'signals':
      return (
        <td style={`padding:4px ${TEXT_PAD_X} 4px ${SIGNALS_PAD_LEFT};text-align:left;overflow:hidden`}>
          <SignalsCell signals={sessionSignals(sess)} />
        </td>
      )
    case 'turns':
      return (
        <td style={`${num};color:var(--muted)`}>
          {sess.errors > 0 && <><span style="color:var(--error)" title={`${sess.errors} error${sess.errors === 1 ? '' : 's'}`}>{sess.errors} err</span>{' · '}</>}
          {sess.turns}
        </td>
      )
    case 'duration':
      return <td style={`${num};color:var(--muted)`}>{formatMs(sess.durationMs)}</td>
    case 'tokens':
      return (
        <td style={`${num};color:var(--muted)`} title={sess.turns > 1 ? 'Input is accumulated across all turns (cache reads counted each turn). See Peak ctx/turn in trace detail for actual context window size.' : undefined}>
          {formatCompact(sess.inputTokens + sess.outputTokens)}
        </td>
      )
    case 'cost':
      // Plain text colour: green read as "good", not "a cost". An unpriced trace shows "—" with
      // the reason; its error count stays in the Turns column.
      return (
        <td style={num}>
          {!cost.modelUnknown && cost.totalUsd > 0
            ? <span style="color:var(--fg)">{fmtUsd(cost.totalUsd)}</span>
            : (() => {
                const why = cost.modelUnknown
                  ? `Couldn't be priced: ${sess.model ? `no rates for ${sess.model} in the pricing table` : 'the model wasn\'t recorded'}`
                  : 'No cost: this trace recorded no billable tokens'
                return <span style="color:var(--muted)" title={why} aria-label={why} tabIndex={0}>—</span>
              })()
          }
        </td>
      )
    case 'limit':
      // One Claude Code / Codex subscription window (5h, else weekly); blank when there's no value.
      return (
        <td style={`${num};color:var(--muted)`}>
          <LimitUsedCell sessionId={sess.sessionId} />
        </td>
      )
  }
}

function SessionRow({ sess, columns, columnCount, conversation, linkAbove, linkBelow }: {
  sess: SessionSummaryCard
  /** The data columns drawn, in order (the Columns menu's layout less any with nothing to show),
   *  and the row's total cell count with the marker and chevron. */
  columns: readonly TraceColumnId[]; columnCount: number
  conversation?: { color: string; index: number; total: number; memberIds: string[]; firstPrompt: string }
  /** The neighbouring visible row is another part of this same conversation, so the line joining
   *  their dots runs up / down through this row. Only set while the conversation is isolated. */
  linkAbove?: boolean; linkBelow?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const isFocused = focusedSessionId.value === sess.sessionId
  const rowRef = useRef<HTMLTableRowElement>(null)
  const cost = calcSessionCost(sess)
  const color = getAgentColorVar(sess.source)
  const agentName = getAgentSourceLabel(sess.source)
  const agentTag = getAgentTagLabel(sess.source)
  const prompt = sess.userRequest ?? ''
  const isIsolatedToThisGroup = conversation ? isSameIdSet(evidenceSessionIds.value, conversation.memberIds) : false

  const detailRef = useRef<HTMLTableRowElement>(null)

  // Scrolls the table's scroll region (the active .panel) so `target`'s top sits flush under the
  // table's sticky thead — never hidden beneath it, which plain scrollIntoView would do.
  function scrollUnderHeader(target: HTMLElement, offset: number, smooth: boolean) {
    const scroller = target.closest('.panel')
    const thead = target.closest('table')?.tHead
    if (!scroller || !thead) return
    const delta = target.getBoundingClientRect().top - thead.getBoundingClientRect().bottom - offset
    if (Math.abs(delta) > 1) scroller.scrollBy({ top: delta, behavior: smooth ? scrollBehavior() : 'auto' })
  }

  // An expanded row pins itself just under the table's own sticky thead, so its collapse chevron
  // stays reachable while scrolling a long detail. The offset is measured rather than hardcoded
  // since the header's height follows the webview's font size.
  const [stickyTop, setStickyTop] = useState(0)
  useLayoutEffect(() => {
    if (!expanded) return
    setStickyTop(rowRef.current?.closest('table')?.tHead?.offsetHeight ?? 0)
    // On expand, bring the row to the top with the very top of its detail right below it. Measured
    // off the detail row, not the row itself: a row that's already pinned reports its pinned
    // position, not where it really sits in the table.
    if (detailRef.current) scrollUnderHeader(detailRef.current, rowRef.current?.offsetHeight ?? 0, true)
  }, [expanded])

  useEffect(() => {
    if (focusedSessionId.value !== sess.sessionId) return
    // Focused from elsewhere (another tab, the context bar): expanding scrolls it into place via
    // the layout effect above; an already-open row just needs the scroll.
    if (expanded && detailRef.current) scrollUnderHeader(detailRef.current, rowRef.current?.offsetHeight ?? 0, true)
    else setExpanded(true)
  }, [focusedSessionId.value])

  function toggle() {
    const next = !expanded
    // Collapsing a pinned row (scrolled down into its detail) would otherwise leave the view
    // somewhere below it once the detail disappears — bring the row back into view instead.
    const row = rowRef.current
    const pinned = !next && row !== null && row.getBoundingClientRect().top <= (row.closest('table')?.tHead?.getBoundingClientRect().bottom ?? 0) + 1
    setExpanded(next)
    focusedSessionId.value = next ? sess.sessionId : null
    if (pinned) requestAnimationFrame(() => scrollUnderHeader(row!, 0, false))
  }

  // Opaque when pinned, so detail content scrolling underneath doesn't show through.
  const rowBg = isFocused ? 'linear-gradient(var(--hover),var(--hover)),var(--bg)' : expanded ? 'var(--bg)' : 'transparent'
  const stickyStyle = expanded ? `;position:sticky;top:${stickyTop}px;z-index:1` : ''

  return (
    <>
      <tr
        ref={rowRef}
        class="trace-row"
        onClick={toggle}
        style={`cursor:pointer;background:${rowBg};--pin-bg:${isFocused ? 'linear-gradient(var(--hover),var(--hover)),var(--bg)' : 'var(--bg)'};border-bottom:1px solid var(--vscode-panel-border)${stickyStyle}`}
      >
        {/* Conversation-group marker — a colored dot for sessions that are really one conversation
            split into multiple cards by a long gap (see buildConversationInfo above). An empty
            <td> collapses to zero width under table-layout:auto regardless of the width style, so
            the cell always holds a real child element.
            Clicking it toggles isolating the conversation's sessions (stopPropagation so it
            doesn't also trigger the row's own expand-on-click) via the same evidenceSessionIds
            filter the Advisor tab's "View sessions" button already uses — click again (same
            gesture, same spot) to clear it, same as the banner's "×" but without needing to look
            away to find it. The active conversation's dots render larger and are joined by a line, a
            visible "you are here." */}
        <td style="padding:0;width:8px;position:relative">
          <div style="width:8px;height:100%;min-height:20px" />
          {conversation && (
            <>
              {/* While the conversation is isolated its parts are the only rows, so the dots can be
                  joined: a line from the dot up to the previous part and down to the next. */}
              {isIsolatedToThisGroup && (linkAbove || linkBelow) && (
                <span
                  aria-hidden="true"
                  style={`position:absolute;left:50%;width:2px;margin-left:-1px;top:${linkAbove ? '-1px' : '50%'};bottom:${linkBelow ? '-1px' : '50%'};background:${conversation.color}`}
                />
              )}
              <button
                type="button"
                class="conv-marker"
                aria-pressed={isIsolatedToThisGroup}
                aria-label={`Part ${conversation.index} of ${conversation.total} of the same conversation. Show just this conversation`}
                title={isIsolatedToThisGroup
                  ? `Part ${conversation.index} of ${conversation.total}, showing just this conversation. Click again to clear.`
                  : `Part ${conversation.index} of ${conversation.total} of the same conversation, split into separate rows by a long gap. Click to show just this conversation.`}
                onClick={(e: MouseEvent) => {
                  e.stopPropagation()
                  if (isIsolatedToThisGroup) {
                    evidenceSessionIds.value = null
                    evidenceSessionPrompt.value = null
                  } else {
                    evidenceSessionIds.value = new Set(conversation.memberIds)
                    evidenceSessionLabel.value = 'from this conversation'
                    evidenceSessionPrompt.value = conversation.firstPrompt || null
                  }
                }}
                style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0;border:0;background:transparent;cursor:pointer"
              >
                <span style={`display:block;width:${isIsolatedToThisGroup ? 7 : 5}px;height:${isIsolatedToThisGroup ? 7 : 5}px;border-radius:50%;background:${conversation.color}`} />
              </button>
            </>
          )}
        </td>

        {/* Chevron */}
        <td style="padding:4px 2px 4px 4px;width:16px;color:var(--muted);font-size:var(--fs-xs);white-space:nowrap">
          <button class="trace-expand" aria-label={expanded ? 'Collapse trace' : 'Expand trace'} aria-expanded={expanded} onClick={e => { e.stopPropagation(); toggle() }}><IconChevron direction={expanded ? 'down' : 'right'} size={14} /></button>
        </td>

        {columns.map(id => <TraceCell key={id} id={id} sess={sess} columns={columns} cost={cost} color={color} agentName={agentName} agentTag={agentTag} prompt={prompt} />)}
      </tr>

      {expanded && (
        <tr ref={detailRef} style="border-bottom:1px solid var(--vscode-panel-border)">
          <td colspan={columnCount} style="padding:0">
            <SessionDetail sess={sess} conversation={conversation} />
          </td>
        </tr>
      )}
    </>
  )
}

// ── Column resizing ───────────────────────────────────────────────────────────

/**
 * The handle on a header's right edge. Drag it to set the column's width (kept with the column
 * layout, so Reset to default clears it too); double-click it for the column's default width.
 * From the keyboard it's a splitter: Left and Right arrows change the width by 10px, Home puts
 * the default back. While dragging only the live width changes; the layout is saved on release.
 */
function ColumnResizer({ label, width, onLive, onCommit, onReset }: {
  label: string; width: number
  onLive: (px: number | null) => void; onCommit: (px: number) => void; onReset: () => void
}) {
  const drag = useRef<{ x: number; from: number; px: number } | null>(null)
  return (
    <span
      class="col-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={Math.round(width)}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuemax={MAX_COLUMN_WIDTH}
      tabIndex={0}
      title="Drag to resize. Double-click for the default width."
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        const handle = e.currentTarget as HTMLElement
        handle.setPointerCapture?.(e.pointerId)
        // The header itself is draggable (to move the column); a resize mustn't start that drag.
        if (handle.parentElement) handle.parentElement.draggable = false
        drag.current = { x: e.clientX, from: width, px: width }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d) return
        d.px = clampColumnWidth(d.from + e.clientX - d.x)
        onLive(d.px)
      }}
      onPointerUp={e => {
        const d = drag.current
        if (!d) return
        drag.current = null
        const handle = e.currentTarget as HTMLElement
        handle.releasePointerCapture?.(e.pointerId)
        if (handle.parentElement) handle.parentElement.draggable = true
        onLive(null)
        if (d.px !== d.from) onCommit(d.px)
      }}
      onPointerCancel={e => {
        drag.current = null
        const th = (e.currentTarget as HTMLElement).parentElement
        if (th) th.draggable = true
        onLive(null)
      }}
      onClick={e => e.stopPropagation()}
      onDblClick={e => { e.stopPropagation(); onReset() }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          onCommit(clampColumnWidth(width + (e.key === 'ArrowLeft' ? -10 : 10)))
        } else if (e.key === 'Home') {
          e.preventDefault()
          onReset()
        }
      }}
    />
  )
}

// ── Columns menu ──────────────────────────────────────────────────────────────

/** Where the Columns menu is open, or null when it's closed. The icon in the table's top-left
 *  header cell opens it under itself; right-clicking a header opens it at the pointer. */
const columnsMenuAt = signal<{ x: number; y: number } | null>(null)
/** Columns turned on in the menu that the window is too narrow for right now (fitColumns). */
const squeezedTraceColumns = signal<readonly TraceColumnId[]>([])

function placeMenu(x: number, y: number) {
  return {
    x: Math.max(4, Math.min(x, window.innerWidth - 270)),
    y: Math.max(4, Math.min(y, window.innerHeight - 160)),
  }
}

/** The icon button in the table's top-left header cell that opens and closes the Columns menu. */
function ColumnsMenuButton() {
  const customized = !isDefaultColumnLayout(TRACE_COLUMNS, traceColumnLayout.value)
  const name = customized ? 'Columns (custom)' : 'Columns'
  const open = columnsMenuAt.value !== null
  return (
    <button
      type="button"
      class="tr-columns-button"
      aria-label={name}
      aria-expanded={open}
      title={`${name}: choose, reorder and resize columns, or reset them. Right-click any header for this menu too.`}
      onClick={e => {
        if (open) { columnsMenuAt.value = null; return }
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        columnsMenuAt.value = placeMenu(r.left, r.bottom + 4)
      }}
    >
      <IconColumns size={14} />
      {customized && <span class="tr-columns-dot" aria-hidden="true" />}
    </button>
  )
}

/** The Columns menu: Reset to default at the top, then every column in its current order, each
 *  with a checkbox to show or hide it and arrows to move it (rows can also be dragged, and so can
 *  the headers themselves). It sits outside the table, placed against the window, so a table that
 *  scrolls sideways can't clip it. A click outside it or Escape closes it. */
function ColumnsMenu() {
  const ref = useRef<HTMLDivElement>(null)
  const at = columnsMenuAt.value
  const layout = traceColumnLayout.value
  const hidden = new Set(layout.hidden)
  const customized = !isDefaultColumnLayout(TRACE_COLUMNS, layout)
  const [dragging, setDragging] = useState<TraceColumnId | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const isOpen = at !== null
  useEffect(() => {
    if (!isOpen) return
    function onPointer(e: MouseEvent) {
      if (!(e.target instanceof Element)) return
      if (ref.current?.contains(e.target) || e.target.closest('.tr-columns-button')) return
      columnsMenuAt.value = null
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      columnsMenuAt.value = null
      document.querySelector<HTMLElement>('#sessions-content .tr-columns-button')?.focus()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [isOpen])
  if (!at) return null
  function endDrag() { setDragging(null); setDropAt(null) }
  function onDrop() {
    if (dragging !== null && dropAt !== null) {
      const from = layout.order.indexOf(dragging)
      moveTraceColumnTo(dragging, from < dropAt ? dropAt - 1 : dropAt)
    }
    endDrag()
  }
  const last = layout.order.length - 1
  return (
    <div
      ref={ref}
      class="tr-columns-popover"
      role="group"
      aria-label="Columns"
      style={`top:${at.y}px;left:${at.x}px;bottom:auto;right:auto`}
    >
      <div class="tr-columns-head">
        <span class="tr-columns-title">Columns</span>
        <button type="button" class="tr-reset-btn tr-columns-reset" disabled={!customized} onClick={() => resetTraceColumns()}>Reset to default</button>
      </div>
      <ol class="tr-columns-list" onDragLeave={e => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setDropAt(null) }}>
        {layout.order.map((id, i) => {
          const def = TRACE_COLUMNS.find(c => c.id === id)!
          const noteId = `tr-columns-note-${id}`
          const squeezed = !hidden.has(id) && squeezedTraceColumns.value.includes(id)
          const roomId = `tr-columns-room-${id}`
          const describedBy = [def.conditional ? noteId : '', squeezed ? roomId : ''].filter(Boolean).join(' ')
          return (
            <li
              key={id}
              class={'tr-columns-option' + (dragging === id ? ' is-dragging' : '') + (dropAt === i ? ' drop-before' : '') + (dropAt === i + 1 && i === last ? ' drop-after' : '')}
              draggable
              data-column={id}
              onDragStart={e => { setDragging(id); e.dataTransfer?.setData('text/plain', id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move' }}
              onDragOver={e => {
                if (dragging === null) return
                e.preventDefault()
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
              }}
              onDrop={e => { e.preventDefault(); onDrop() }}
              onDragEnd={endDrag}
            >
              <span class="tr-columns-grip" aria-hidden="true">⠿</span>
              <label class="tr-columns-label" title={def.locked ? 'Always shown: it says which trace a row is. It can still be moved.' : undefined}>
                <input
                  type="checkbox"
                  checked={!hidden.has(id)}
                  disabled={def.locked}
                  aria-label={`${def.label} column`}
                  aria-describedby={describedBy || undefined}
                  onChange={e => setTraceColumnShown(id, (e.target as HTMLInputElement).checked)}
                />
                {def.label}
              </label>
              {def.conditional && <span id={noteId} class="tr-columns-note">{def.conditional}</span>}
              {squeezed && <span id={roomId} class="tr-columns-note" title="Comes back when the window is wider">no room at this width</span>}
              <span class="tr-columns-move">
                <button type="button" aria-label={`Move ${def.label} up`} title="Move up (further left in the table)" disabled={i === 0} onClick={() => moveTraceColumn(id, -1)}><IconChevron direction="up" size={10} /></button>
                <button type="button" aria-label={`Move ${def.label} down`} title="Move down (further right in the table)" disabled={i === last} onClick={() => moveTraceColumn(id, 1)}><IconChevron direction="down" size={10} /></button>
              </span>
            </li>
          )
        })}
      </ol>
      <div class="tr-columns-hint">Drag a header to move its column, or its right edge to resize it. In a narrow window the least-needed columns step back until it's wider, and Prompt stays put while the rest scroll.</div>
    </div>
  )
}

// ── Main Sessions component ───────────────────────────────────────────────────

/** The Traces table's narrowest width, so an opened trace's waterfall keeps room for its labels. */
const TABLE_MIN_WIDTH = 900
/** Prompt's narrowest width: it takes the table's spare width above this. */
const PROMPT_MIN_WIDTH = 240
/** The marker and Columns-button cells before the columns. */
const LEAD_CELLS_WIDTH = 8 + 24
/** Prompt's header and cells stay at the table's left edge while the rest scrolls sideways. */
const PIN_STYLE = 'position:sticky;left:0'

/** Space kept under the pager so it doesn't sit flush against the window's bottom edge. */
const FIT_BOTTOM_GAP = 4

/**
 * While the page size is "Fit", measure how many trace rows fit between the top of the table body
 * and the pager inside the tab's scroll region (`.panel.active`), and keep fitPageSize in step as
 * the window, the filter bars or the banner above the table change size. Rows are measured
 * collapsed: expanding one makes the page taller than the window, and it scrolls, as it should.
 */
function useFitPageSize(contentRef: { current: HTMLElement | null }, footerRef: { current: HTMLElement | null }, active: boolean): void {
  useLayoutEffect(() => {
    const content = contentRef.current
    if (!active || !content) return
    const scroller = content.closest('.panel') as HTMLElement | null
    if (!scroller) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const tbody = content.querySelector('tbody')
        const footer = footerRef.current
        // The second row, when there is one: the first carries half a pixel of the header's
        // border, and dividing by it can lose a whole row on a tall window.
        const rows = tbody?.querySelectorAll<HTMLElement>('tr.trace-row')
        const row = rows && (rows[1] ?? rows[0])
        if (!tbody || !footer || !row || scroller.clientHeight === 0) return
        const tbodyTop = tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
        const available = scroller.clientHeight - tbodyTop - footer.offsetHeight - FIT_BOTTOM_GAP - 1
        const fit = rowsThatFit(available, row.getBoundingClientRect().height)
        if (fit !== undefined) setFitPageSize(fit)
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    observer.observe(content)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [active])
}

// The last trace the table turned to (see useTurnToFocusedTrace). Module-level so a tab switch that
// remounts the table doesn't turn back to an old trace the user has since paged away from.
let turnedToSessionId: string | null = null

/** A trace opened from another tab (Analytics' Top 10, a chart dot, an alert) may sit on a later
 *  page, where its row isn't rendered and so can't expand. Turn to its page once, when it's
 *  opened; its row then mounts focused and expands itself (SessionRow). Paging away afterwards
 *  is left alone. */
function useTurnToFocusedTrace(): void {
  const focusedId = focusedSessionId.value
  useEffect(() => {
    if (!focusedId) { turnedToSessionId = null; return }
    if (focusedId === turnedToSessionId) return
    turnedToSessionId = focusedId
    const page = pageOfSession(focusedId)
    if (page !== undefined && page !== sessionsPage.peek()) sessionsPage.value = page
  }, [focusedId])
}

export function Sessions() {
  useTurnToFocusedTrace()
  // The width of the column being dragged, before it's saved on release.
  const [liveWidth, setLiveWidth] = useState<{ id: TraceColumnId; px: number } | null>(null)
  const columnWidths = traceColumnLayout.value.widths
  /** A column's width now: mid-drag, dragged and saved, or its default. Prompt (null) has none. */
  const widthOf = (id: TraceColumnId): number | null =>
    COLUMN_WIDTH[id] === null ? null : liveWidth?.id === id ? liveWidth.px : columnWidths[id] ?? COLUMN_WIDTH[id]
  // Dragging one header onto another moves its column there: before or after the target,
  // whichever half of it the pointer is over.
  const [dragColumn, setDragColumn] = useState<TraceColumnId | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: TraceColumnId; side: 'before' | 'after' } | null>(null)
  function thDrag(id: TraceColumnId) {
    return {
      draggable: true,
      'data-column': id,
      class: (dragColumn === id ? 'th-dragging' : '') + (dropTarget?.id === id ? ' th-drop-' + dropTarget.side : '') + (id === 'prompt' ? ' tr-pinned' : ''),
      onDragStart: (e: DragEvent) => {
        setDragColumn(id)
        e.dataTransfer?.setData('text/plain', id)
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      },
      onDragOver: (e: DragEvent) => {
        if (dragColumn === null) return
        e.preventDefault()
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const side = e.clientX < r.left + r.width / 2 ? 'before' : 'after'
        if (dropTarget?.id !== id || dropTarget.side !== side) setDropTarget({ id, side })
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        if (dragColumn !== null && dropTarget) moveTraceColumnNextTo(dragColumn, dropTarget.id, dropTarget.side)
        setDragColumn(null)
        setDropTarget(null)
      },
      onDragEnd: () => { setDragColumn(null); setDropTarget(null) },
    }
  }
  function resizer(id: TraceColumnId) {
    const px = widthOf(id)
    if (px === null) return null
    const label = TRACE_COLUMNS.find(c => c.id === id)!.label
    return (
      <ColumnResizer
        label={label}
        width={px}
        onLive={live => setLiveWidth(live === null ? null : { id, px: live })}
        onCommit={next => setTraceColumnWidth(id, next)}
        onReset={() => setTraceColumnWidth(id, null)}
      />
    )
  }
  const sessions = filteredSessions.value
  const hasAny = (sessionSummary.value?.sessions?.length ?? 0) > 0
  const showWorkspace = availableWorkspaces.value.length > 1
  const showOutcome = hasAnyWorkspace.value

  const sortKey = sessionSortKey.value
  const sortDir = sessionSortDir.value

  function sortArrow(key: SortKey) {
    if (sortKey !== key) return <span aria-hidden="true" class="sort-indicator" style="opacity:0.3">↕</span>
    return <span aria-hidden="true" class="sort-indicator" style="color:var(--accent)">{sortDir === 'desc' ? '▼' : '▲'}</span>
  }

  function onSortClick(key: SortKey) {
    if (sessionSortKey.value === key) {
      sessionSortDir.value = sessionSortDir.value === 'desc' ? 'asc' : 'desc'
    } else {
      sessionSortKey.value = key
      sessionSortDir.value = 'desc'
    }
    // A new order makes page 3's rows an arbitrary slice — start again from the top.
    sessionsPage.value = 0
  }

  const thBase = 'font-size:var(--fs-xs);font-weight:600;white-space:nowrap;user-select:none'
  const thSort = thBase + ';cursor:pointer;color:var(--fg)'
  /** A sortable header. A number column's header is right-aligned like its cells, with the sort
   *  arrow before the label so the label's last letter lines up with the numbers' last digit. */
  function sortHeader(id: TraceColumnId, key: SortKey, label: string, numeric = false, title?: string, padding?: string) {
    const position = id === 'prompt' ? `${PIN_STYLE};z-index:2;background:var(--bg)` : 'position:relative'
    return <th {...thDrag(id)} scope="col" aria-sort={sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} style={`${position};text-align:${numeric ? 'right' : 'left'};${padding ?? cellPad(numeric, '3px')};${thSort}`}>
      <button class={'sort-button' + (numeric ? ' sort-button-num' : '')} onClick={() => onSortClick(key)} title={title} {...(title ? { 'data-tip-html': true } : {})}>
        {numeric && sortArrow(key)}{label}{!numeric && sortArrow(key)}
      </button>
      {resizer(id)}
    </th>
  }

  function header(id: TraceColumnId) {
    switch (id) {
      case 'agent': return sortHeader(id, 'source', 'Agent')
      case 'started': return sortHeader(id, 'start_time', 'Started', false, `<b>Started</b>\nWhen the trace began. Marks after the time flag what's unusual about a trace:\nLog = read from a log file, with no timing or speed data\nArrow = started by the agent (a sub-task or an API call), not typed by a person\nP = partial capture: the trace's record is incomplete\nRed count = errors in the trace (in the Turns column when that's showing)`)
      case 'model': return sortHeader(id, 'model', 'Model')
      case 'language': return sortHeader(id, 'language', 'Lang', false, '<b>Language</b>\nMost common code language among the files the agent read or changed (README/config/lockfiles excluded), abbreviated (TS, Py, C++…); hover a cell for the full name. "+1" means a second language was touched too; hover it for both. "—" means a trace stored before language tracking.')
      case 'changes': return sortHeader(id, 'lines', 'Changes', false, '<b>Changes</b>\nFiles the agent edited or wrote, and lines its own edit/write tool calls added (+) and removed (−). Agent-authored edits, not git commit stats. Lines show "+? −?" (unknown, not zero) when the agent\'s logs don\'t record edit contents.')
      case 'prompt': return sortHeader(id, 'prompt', 'Prompt (ID)')
      case 'repo': return sortHeader(id, 'workspace', 'Repo (ID)', false, `<b>Repo (ID)</b>\nSort by repo`)
      case 'outcome': return (
        <th {...thDrag(id)} scope="col" aria-sort={sortKey === 'outcome' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} style={`position:relative;text-align:left;padding:3px ${TEXT_PAD_X};${thSort};color:var(--tr-brand)`}>
          <button class="sort-button" onClick={() => onSortClick('outcome')} title={`<b>Git outcome</b>\nWhether each trace's changed files are merged into the trunk branch (check), committed but not yet merged (filled dot), or still uncommitted (half-filled circle), per local git history`} data-tip-html>Out{sortArrow('outcome')}</button>
          {resizer(id)}
        </th>
      )
      case 'signals': return sortHeader(id, 'signals', 'Signals', false, `<b>Signals</b>\nBehavioral signals detected during the trace: context flooding, retry loops, runaway cost, and similar patterns Advisor also flags. Based on general heuristics and may include false positives. Review before acting on them.`, `padding:3px ${TEXT_PAD_X} 3px ${SIGNALS_PAD_LEFT}`)
      case 'turns': return sortHeader(id, 'turns', 'Turns', true, '<b>Turns</b>\nErrors, when a trace has any, show in red before its turn count.')
      case 'duration': return sortHeader(id, 'duration_ms', 'Duration', true)
      case 'tokens': return sortHeader(id, 'total_tokens', 'Tokens', true, '<b>Tokens</b>\nAccumulated input and output tokens across all turns')
      case 'cost': return sortHeader(id, 'cost', 'Est Cost', true)
      case 'limit': return (
        <th {...thDrag(id)} scope="col" tabIndex={0} style={`position:relative;text-align:right;${cellPad(true, '3px')};${thBase};color:var(--fg)`} title={`<b>Limit</b>\nShare of your Claude or ChatGPT plan's 5-hour window this trace used (weekly when there's no 5-hour reading). Expand a trace for every window and any limit hits. ≈ means estimated. ⛔ means the trace hit a limit.`} data-tip-html>Limit{resizer(id)}</th>
      )
    }
  }

  // Rendering every matching session as its own live component with no cap is what made the table
  // unusable on a long history — see getSessionsPagination's own doc comment (state.ts) for why the
  // clamping happens there rather than here.
  const { page, totalPages, pageSize } = getSessionsPagination(sessions.length)
  const pageSessions = sessions.slice(page * pageSize, (page + 1) * pageSize)
  const contentRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)
  // The width the table has to fit in, kept current as the window is resized.
  const regionRef = useRef<HTMLDivElement>(null)
  const [regionWidth, setRegionWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = regionRef.current
    if (!el) return
    const measure = () => setRegionWidth(el.clientWidth || null)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useFitPageSize(contentRef, footerRef, sessionsPageSizeChoice.value === 'fit' && pageSessions.length > 0)
  // Only when a row on this page has a value — an all-blank column is UI without data.
  const showLimit = showLimitColumn(pageSessions, planUsage.value)
  // The menu's layout, less the columns with nothing to show here: Repo with only one repo, Outcome
  // with no repo at all, Limit with no plan reading on this page (an all-blank column is UI
  // without data).
  const wanted = shownTraceColumns.value.filter(id =>
    id === 'repo' ? showWorkspace : id === 'outcome' ? showOutcome : id === 'limit' ? showLimit : true)
  // A window narrower than those columns leaves out the least-needed ones (COLUMN_GIVE_WAY) until
  // the rest fit; nothing is saved, so they come back when the window is wider. Below
  // TABLE_MIN_WIDTH the table scrolls sideways anyway, so every column chosen stays there, a
  // scroll away, with Prompt pinned.
  const fit = regionWidth === null || regionWidth < TABLE_MIN_WIDTH
    ? { shown: wanted, squeezed: [] as TraceColumnId[] }
    : fitColumns(TRACE_COLUMNS, wanted, id => widthOf(id) ?? PROMPT_MIN_WIDTH, regionWidth - LEAD_CELLS_WIDTH, COLUMN_GIVE_WAY)
  const columns = fit.shown
  const squeezedKey = fit.squeezed.join(',')
  useEffect(() => { squeezedTraceColumns.value = squeezedKey ? squeezedKey.split(',') as TraceColumnId[] : [] }, [squeezedKey])
  const conversationInfo = buildConversationInfo(sessions)
  // Fixed widths for every column but Prompt, which takes the rest (and at least PROMPT_MIN_WIDTH).
  const widths: Array<number | null> = [8, 24, ...columns.map(id => widthOf(id))]
  const columnCount = widths.length
  // An opened trace's detail spans the whole table, and its waterfall needs room to label each
  // idle stretch, so a narrow panel scrolls sideways at TABLE_MIN_WIDTH rather than squeezing it.
  const minWidth = Math.max(TABLE_MIN_WIDTH, widths.reduce<number>((sum, w) => sum + (w ?? PROMPT_MIN_WIDTH), 0))

  // Fetches git outcomes for just the current page (bounded by pagination already, same cap/
  // stagger the Outcome filter uses — see requestGitOutcomesFor) so the outcome shape
  // next to each repo name has data without computing it for every off-screen session.
  useEffect(() => { if (showOutcome) requestGitOutcomesFor(pageSessions) }, [showOutcome, pageSessions])

  return (
    <div id="sessions-content" ref={contentRef} style="padding-top:8px">
      <AgentHealthBanner />
      <WeekGlanceStrip />
      <ResultsStrip />
      <div ref={regionRef} role="region" aria-label="Traces table" tabIndex={0}>
      {/* Every column but Prompt has a fixed width, so a wide panel's spare space all goes to
          Prompt instead of being spread across the narrow number columns as gaps. min-width
          keeps Prompt at least 240px whichever optional columns are showing. */}
      <table class="trace-table" style={`width:100%;border-collapse:collapse;font-size:11px;min-width:${minWidth}px`}>
        <colgroup>
          {widths.map((w, i) => <col key={i} style={w === null ? undefined : `width:${w}px`} />)}
        </colgroup>
        <thead>
          <tr
            style="border-bottom:2px solid var(--vscode-panel-border)"
            onContextMenu={e => { e.preventDefault(); columnsMenuAt.value = placeMenu(e.clientX, e.clientY) }}
          >
            <th style="width:5px;padding:0;color:var(--muted)" tabIndex={0} aria-label="Conversation marker" title={`<b>Conversation marker</b>\nA colored dot marks traces that are really one conversation split into multiple rows by a long gap between them. Click a dot to show just that conversation; the dots are then joined by a line.`} data-tip-html>
              <ConversationGlyph />
            </th>
            <th style="width:16px;padding:3px 2px 3px 4px;text-align:center"><ColumnsMenuButton /></th>
            {columns.map(id => <Fragment key={id}>{header(id)}</Fragment>)}
          </tr>
        </thead>
        <tbody>
          {sessions.length === 0 && <tr><td colspan={columnCount}><div class="empty-state" role="status">{hasAny ? 'No traces match the active filters. Change a filter or use Clear Filters to show all traces.' : logIngestProgress.value ? 'Loading traces from local logs…' : <NoTracesYet />}</div></td></tr>}
          {pageSessions.map((sess, i) => {
            const conversation = conversationInfo.get(sess.sessionId)
            const sameAs = (other: SessionSummaryCard | undefined) =>
              !!conversation && !!other && conversationInfo.get(other.sessionId)?.memberIds === conversation.memberIds
            return (
              <SessionRow
                key={sess.sessionId} sess={sess}
                columns={columns} columnCount={columnCount}
                conversation={conversation}
                linkAbove={sameAs(pageSessions[i - 1])} linkBelow={sameAs(pageSessions[i + 1])}
              />
            )
          })}
        </tbody>
      </table>
      </div>
      <ColumnsMenu />
      {/* The table's one control row: Export, the count, columns and paging. The filter bar above
          holds only filters. */}
      <div class="trace-pagination" ref={footerRef} style="padding:6px 8px;font-size:11px;color:var(--muted);border-top:1px solid var(--vscode-panel-border);display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:8px">
        {window.__VERSION__ && <span title="TraceRoost version">v{window.__VERSION__}</span>}
        <button
          class="tr-reset-btn"
          title="Export the traces that match your filters, redacted or in full"
          aria-expanded={exportOpen.value}
          onClick={() => { exportOpen.value = true }}
          style="border:1px solid var(--vscode-panel-border);background:transparent;color:var(--fg)"
        >Export…</button>
        <span style="display:flex;align-items:center;gap:8px;margin-left:auto">
            <span style="font-variant-numeric:tabular-nums">Showing {sessions.length === 0 ? 0 : page * pageSize + 1}–{Math.min((page + 1) * pageSize, sessions.length)} of {sessions.length}</span>
            <PageSizeSelect />
            <SessionsPager page={page} totalPages={totalPages} />
        </span>
      </div>
    </div>
  )
}
