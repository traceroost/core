import { useState } from 'preact/hooks'
import clsx from 'clsx'
import { filteredSessions, sessionSummary, insightFilter, ignoredInsightKeys } from '../state'
import { buildDisplaySummary, getAgentSourceLabel, getSessionGlobalNumber, formatSessionTime, plural } from '../utils'
import type { Insight, InsightFilter, SessionSummaryCard, SignalStep, TimelineEntry } from '../types'
import { LOOP_SIGNAL_ICON_TYPE, SIGNAL_ICON, SignalBadge } from '../signalIcons'
import { formulaFor } from '../signalFormulas'
import { capSteps, evidenceStep, evidenceClipboardLines, hasEvidence, InsightEvidence } from '../signalEvidence'
import { IconInfo, IconWarning } from '../icons'

type EffSummary = ReturnType<typeof buildDisplaySummary>['efficiency']

type InsightTakeaways = {
  loopCount: number
  hasContextBloat: boolean
  hasCacheIssue: boolean
  hasToolIssue: boolean
  hasRepeatedOperations: boolean
}

function insightScopeLabel(filter: InsightFilter): string {
  if (filter === 'loop') return 'loop insights'
  if (filter === 'efficiency') return 'efficiency insights'
  return 'insights'
}

function noActiveTakeawayText(filter: InsightFilter): string {
  if (filter === 'loop') return 'No active signals in this view.'
  if (filter === 'efficiency') return 'No active efficiency issues in this view.'
  return 'No significant inefficiencies detected. Token usage looks healthy.'
}

// Promoted to the backend taxonomy (src/loopDetector.ts) — matched by _loopType here rather than
// title text, since their titles are now "patternName — evidence" instead of the old ad-hoc
// "N tool failure(s)" / "Large tool results" wording that the title-matching below used to catch.
const TOOL_ISSUE_LOOP_TYPES = new Set(['chronic_tool_failures', 'context_flooding_risk'])

function summarizeTakeaways(insights: Insight[]): InsightTakeaways {
  const summary: InsightTakeaways = {
    loopCount: 0,
    hasContextBloat: false,
    hasCacheIssue: false,
    hasToolIssue: false,
    hasRepeatedOperations: false,
  }

  for (const insight of insights) {
    const title = insight.title.toLowerCase()
    if (insight.category === 'loop') summary.loopCount++
    if (title.includes('context grew') || title.includes('starts with')) summary.hasContextBloat = true
    if (title.includes('cache reuse')) summary.hasCacheIssue = true
    if (title.includes('tool definitions') || (insight._loopType && TOOL_ISSUE_LOOP_TYPES.has(insight._loopType))) summary.hasToolIssue = true
    if (title.includes('files read multiple') || title.includes('duplicate searches') || /\bfiles? appears? in most traces/.test(title)) summary.hasRepeatedOperations = true
  }

  return summary
}

// ── Why-this-matters tooltips (shown on ⓘ next to Recommendation label) ──────

const HELP_WHY: Record<string, string> = {
  'help-context-bloat':        'Every LLM turn receives the full conversation so far. Each extra token in context multiplies cost across every remaining turn: a 10K growth in one trace can mean 50K+ extra tokens billed.',
  'help-large-context':        'Instruction files are sent on every LLM call in every trace. 10,000 extra tokens in CLAUDE.md = 10,000 extra tokens per call, forever, regardless of task size.',
  'help-files-repeated':       'Each re-read appends the full file to context again. Re-reading a 500-line file 4 times wastes ~2,000 tokens on every subsequent call in that trace.',
  'help-high-turns':           'Each additional LLM call costs tokens and time. Iterative discovery is ~10× more expensive than providing the same context upfront in the initial prompt.',
  'help-duplicate-searches':   'Repeated searches append identical results to context without progress. The growing context also makes the model more likely to repeat the search again.',
  'help-tool-failures':        'Each failure adds error text to context and forces a recovery turn. A cascade of 3 failures can waste 30,000+ tokens before a single useful edit is made.',
  'help-large-results':        'Tool results are appended to context in full. A 50 KB file read adds ~12,500 tokens to every subsequent call in that trace, not just the call that read it.',
  'help-tool-overhead':        'Every LLM call includes all tool JSON schemas. 70+ tools = 8,000–15,000 overhead tokens per call that cannot be reduced by shortening your prompt.',
  'help-cache-rate':           'Tokens reused from the cache cost roughly 10× less than tokens processed fresh. Going from 0% to 60% reused cuts trace cost by 80–90% with no change to model behavior.',
  'help-tool-deadlock':        'The agent is burning tokens repeating identical calls with zero progress. This loop runs until the context limit is hit: entire trace cost with nothing accomplished.',
  'help-state-spiral':         'Conflicting constraints cause the agent to undo its own work. Each oscillation adds both the edit and the revert to context, accelerating cost with each cycle.',
  'help-hallucination':        'Each failed fix attempt adds the error to context, which anchors the model further from the real solution. The longer it runs, the harder it self-corrects.',
  'help-runaway-steps':        'Scope creep compounds: each extra step the agent takes grows context for all future steps. 90-step traces can cost 10–20× a well-scoped 5-step equivalent.',
  'help-context-accumulation': 'The context sent to the model is growing while its output shrinks: cost per call is compounding with diminishing returns. Continuing will likely hit the context limit with nothing saved.',
  'help-chronic-tool-unreliability': 'Each failure adds error text to context and forces a recovery turn. A cascade of 3 failures can waste 30,000+ tokens before a single useful edit is made.',
  'help-context-flooding-risk': 'Tool results are appended to context in full. A 50 KB file read adds ~12,500 tokens to every subsequent call in that trace, not just the call that read it.',
  'help-fabricated-dependency': 'An import of a package that isn\'t installed fails several steps later, at install or at runtime, with an error that looks unrelated, and the agent then spends turns chasing the wrong cause.',
  'help-unverified-submission': 'A session that ends on a failing check looks finished. The failure surfaces later, in CI or in review, after the context that would have made it a one-line fix is gone.',
  'help-file-reread':          'Each re-read appends the full file to context again. Three avoidable re-reads of a large file cost about one extra full LLM call.',
  'help-cache-miss':           'Saving context to the cache costs 1.25× the normal token price; reusing it from the cache costs 0.1×. One changed character near the start of the context means everything after it is saved again, and so does any turn after a pause longer than the cache keeps it (an hour on a subscription, five minutes on an API key).',
  'help-budget-overrun':       'A cap you set is the one signal whose threshold is yours. Crossing it mid-session is the moment to look for the loop that is driving the cost, not after the bill.',
  'help-model-tier-mismatch':  'Read-only research (grep, read, list) produces short output a smaller model handles as well. On a premium model that stretch costs 5–10× what it needs to.',
}

// ── Insight generation ────────────────────────────────────────────────────────

export function generateInsights(
  summary: { sessions: SessionSummaryCard[]; efficiency: EffSummary },
  allSessions?: SessionSummaryCard[],
): Insight[] {
  const insights: Insight[] = []
  const { sessions, efficiency: eff } = summary

  if (!sessions.length) return insights

  // ── Per-session insights ────────────────────────────────────────────────────

  sessions.forEach((sess, idx) => {
    const timeline = sess.timeline ?? []
    // Timeline positions alongside the entries, so each check below can name the steps it counted.
    const llmIdx = timeline.flatMap((e, i) => e.type === 'llm' && (e.inputTokens ?? 0) > 0 ? [i] : [])
    const llmEntries = llmIdx.map(i => timeline[i])
    const globalNum = getSessionGlobalNumber(sess) || (idx + 1)
    const reqSnippet = (sess.userRequest ?? '').slice(0, 60)

    // Context growth
    if (llmEntries.length >= 3) {
      const first = llmEntries[0].inputTokens ?? 0
      const last = llmEntries[llmEntries.length - 1].inputTokens ?? 0
      const growth = last - first
      const growthPct = first > 0 ? (growth / first) * 100 : 0
      if (growthPct > 20 && growth > 2000) {
        // The baseline, the end point, and the three calls whose context jumped most — where the
        // growth actually came from.
        const steps: SignalStep[] = [
          evidenceStep(timeline, llmIdx[0], 'first call: ' + first.toLocaleString() + ' tokens sent', 'context'),
          evidenceStep(timeline, llmIdx[llmIdx.length - 1], 'last call: ' + last.toLocaleString() + ' tokens sent'),
        ]
        llmEntries.slice(1)
          .map((e, k) => ({ i: llmIdx[k + 1], d: (e.inputTokens ?? 0) - (llmEntries[k].inputTokens ?? 0) }))
          .filter(j => j.d > 0)
          .sort((a, b) => b.d - a.d)
          .slice(0, 3)
          .forEach(j => steps.push(evidenceStep(timeline, j.i, 'context grew ' + j.d.toLocaleString() + ' tokens over the previous call')))
        insights.push({
          severity: 'warning', category: 'efficiency', sessionIdx: idx,
          helpId: 'help-context-bloat',
          title: '[Trace ' + globalNum + '] Context grew ' + growthPct.toFixed(0) + '%',
          detail: 'The tokens sent to the model grew from ' + first.toLocaleString() + ' to ' + last.toLocaleString()
            + ' (+' + growth.toLocaleString() + ') across ' + plural(llmEntries.length, 'model call')
            + (reqSnippet ? ' for "' + reqSnippet + '"' : '') + '.',
          action: 'The first call used ' + first.toLocaleString() + ' tokens. Audit your instruction files '
            + '(CLAUDE.md, .agent.md, system prompt). Remove verbose examples and anything the agent '
            + 'can discover via tools. Target <5,000 tokens for combined static instructions.',
          trigger: 'The tokens sent to the model per call grew from ' + first.toLocaleString() + ' to ' + last.toLocaleString()
            + ' (+' + growth.toLocaleString() + ', or ' + growthPct.toFixed(0) + '%) across ' + plural(llmEntries.length, 'model call') + '.'
            + ' Each call sends the whole conversation so far, so this growth is sent again with every later call.'
            + ' Flagged when the growth is over 20% and over 2,000 tokens.',
          ...capSteps(steps),
        })
      }
    }

    // Files read multiple times
    const fileReads: Record<string, number> = {}
    const fileReadIdx: Record<string, number[]> = {}
    timeline.forEach((e, i) => {
      if (e.type !== 'tool') return
      const m = (e.label ?? '').match(/^read_file\s+(\S+)/)
      if (m) { fileReads[m[1]] = (fileReads[m[1]] ?? 0) + 1; (fileReadIdx[m[1]] ??= []).push(i) }
    })
    const repeats = Object.keys(fileReads).filter(f => fileReads[f] > 1)
    if (repeats.length > 0) {
      const topFile = repeats.sort((a, b) => fileReads[b] - fileReads[a])[0]
      const steps = repeats.flatMap(f => fileReadIdx[f].map((i, k) => evidenceStep(timeline, i,
        k === 0 ? 'first read of ' + f : 'read ' + f + ' again (' + (k + 1) + ' of ' + fileReads[f] + ')', k === 0 ? 'context' : 'trigger')))
      insights.push({
        severity: 'info', category: 'efficiency', sessionIdx: idx,
        helpId: 'help-files-repeated',
        title: '[Trace ' + globalNum + '] Files read multiple times',
        detail: repeats.map(f => f + ' (' + fileReads[f] + '×)').join(', ') + '.',
        action: repeats.length === 1
          ? 'The agent read ' + topFile + ' ' + fileReads[topFile] + ' times. '
            + 'Mention its path explicitly at the start of your prompt so the agent finds it without re-reading.'
          : 'The agent re-read ' + repeats.length + ' files, most often ' + topFile + ' (' + fileReads[topFile] + '×). '
            + 'Try opening with the key paths listed: e.g. "The main files are: ' + repeats.slice(0, 2).join(', ') + '".',
        trigger: plural(repeats.length, 'file') + (repeats.length === 1 ? ' was' : ' were') + ' read more than once in this trace (with read_file); '
          + topFile + ' most often, ' + fileReads[topFile] + ' times.'
          + ' Each re-read adds the whole file to the context again.'
          + ' Flagged on any second read of a file.',
        ...capSteps(steps),
      })
    }

    // High LLM call count
    if (sess.totalLlmCalls > 8 && (sess.userRequest ?? '').length < 80) {
      const topTools = Object.entries(sess.toolCounts ?? {})
        .sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([t, n]) => t + ' ×' + n).join(', ')
      insights.push({
        severity: 'info', category: 'efficiency', sessionIdx: idx,
        helpId: 'help-high-turns',
        trigger: sess.totalLlmCalls + ' turns for a ' + (sess.userRequest ?? '').length + '-character prompt.'
          + ' A short prompt often leaves the agent to discover what a longer one would have told it.'
          + ' Flagged above 8 turns when the prompt is under 80 characters.',
        ...capSteps(llmIdx.map((i, k) => evidenceStep(timeline, i, 'model call ' + (k + 1) + ' of ' + llmIdx.length))),
        title: '[Trace ' + globalNum + '] ' + sess.totalLlmCalls + ' turns',
        detail: '"' + reqSnippet + '" took ' + sess.totalLlmCalls + ' turns and '
          + plural(sess.totalToolCalls, 'tool call') + (topTools ? ' (' + topTools + ')' : '') + '.',
        action: 'For ' + sess.totalLlmCalls + '-turn trace, break the task into smaller pieces with '
          + 'explicit stopping conditions. Provide specific file paths and line numbers so the agent '
          + 'spends turns doing instead of exploring.',
      })
    }

    // Oversized starting context
    const firstLlm = llmEntries[0]
    if (firstLlm && (firstLlm.inputTokens ?? 0) > 15000) {
      insights.push({
        severity: 'warning', category: 'efficiency', sessionIdx: idx,
        helpId: 'help-large-context',
        trigger: 'The first model call already sent ' + (firstLlm.inputTokens ?? 0).toLocaleString()
          + ' tokens to the model, before any tool result was added.'
          + ' That starting context is sent again with every later call.'
          + ' Flagged above 15,000 tokens.',
        ...capSteps([evidenceStep(timeline, llmIdx[0], (firstLlm.inputTokens ?? 0).toLocaleString() + ' tokens sent on the first call')]),
        title: '[Trace ' + globalNum + '] Starts with ' + (firstLlm.inputTokens ?? 0).toLocaleString() + ' tokens of context',
        detail: 'The very first model call already sent ' + (firstLlm.inputTokens ?? 0).toLocaleString()
          + ' tokens, before any tool results were added.',
        action: 'Audit your instruction files: ' + (firstLlm.inputTokens ?? 0).toLocaleString()
          + ' tokens before the first tool call is the baseline overhead. Remove verbose examples '
          + 'and information the agent can discover via tools. Target <5,000 tokens for combined instructions.',
      })
    }

    // Duplicate searches
    const searches: Record<string, number> = {}
    const searchIdx: Record<string, number[]> = {}
    timeline.forEach((e, i) => {
      if (e.type !== 'tool') return
      const m = (e.label ?? '').match(/^(grep_search|file_search)\s+(.+)$/)
      if (m) {
        const key = m[1] + ':' + m[2].replace(/\s+/g, ' ').trim()
        searches[key] = (searches[key] ?? 0) + 1
        ;(searchIdx[key] ??= []).push(i)
      }
    })
    const dupes = Object.keys(searches).filter(k => searches[k] > 1)
    if (dupes.length > 0) {
      const examples = dupes.slice(0, 2).map(d => {
        const [, pattern] = d.split(':')
        return '"' + pattern?.trim().slice(0, 40) + '"'
      })
      const steps = dupes.flatMap(d => searchIdx[d].map((i, k) => evidenceStep(timeline, i,
        k === 0 ? 'first search for this pattern' : 'same search again (' + (k + 1) + ' of ' + searches[d] + ')',
        k === 0 ? 'context' : 'trigger')))
      insights.push({
        severity: 'info', category: 'efficiency', sessionIdx: idx,
        helpId: 'help-duplicate-searches',
        trigger: plural(dupes.length, 'search', 'searches') + (dupes.length === 1 ? ' was' : ' were') + ' run more than once with exactly the same text.'
          + ' Each repeat adds the same results to the context again.'
          + ' Flagged on any repeat.',
        ...capSteps(steps),
        title: '[Trace ' + globalNum + '] Duplicate searches',
        detail: plural(dupes.length, 'search', 'searches') + ' repeated: ' + examples.join(', ') + '.',
        action: 'These repeated searches suggest the agent was uncertain where to look. '
          + 'Include directory names or specific file paths in your prompt, e.g. '
          + '"search in src/api/" instead of a broad pattern.',
      })
    }

    // Loop signals — includes chronic_tool_failures and context_flooding_risk, which used to be
    // computed here as separate ad-hoc "Tool failures" / "Large tool results" checks. Promoted
    // into the shared backend taxonomy (src/loopDetector.ts) so MCP tools and the Instruction
    // Advisor's cross-session aggregation can see them too, not just this tab — removed the
    // duplicate local computation rather than compute the same thing twice.
    const loopHelpIds: Record<string, string> = {
      exact_tool_repeat:  'help-tool-deadlock',
      edit_revert_cycle:  'help-state-spiral',
      error_recurrence:   'help-hallucination',
      runaway_steps:      'help-runaway-steps',
      token_runaway:      'help-context-accumulation',
      chronic_tool_failures: 'help-chronic-tool-unreliability',
      context_flooding_risk: 'help-context-flooding-risk',
      // The nine below were missing until 2026-10: their cards had no ⓘ tooltip and no link
      // into Help's Signals section. Keep this map exhaustive over LoopSignalType.
      hallucinated_import:     'help-fabricated-dependency',
      failed_check_submission: 'help-unverified-submission',
      tool_call_cycle:         'help-tool-deadlock',
      file_reread:             'help-file-reread',
      cache_miss:              'help-cache-miss',
      ttl_expiry:              'help-cache-miss',
      low_cache_hit_ratio:     'help-cache-miss',
      budget_overrun:          'help-budget-overrun',
      model_tier_mismatch:     'help-model-tier-mismatch',
    }
    ;(sess.loopSignals ?? []).forEach(sig => {
      const examplesText = sig.examples?.length > 0 ? '\n\nExamples: ' + sig.examples.join(' · ') : ''
      insights.push({
        severity: ('loop-' + sig.severity) as Insight['severity'],
        category: 'loop', sessionIdx: idx,
        helpId: loopHelpIds[sig.type],
        title: '[Trace ' + globalNum + '] ' + sig.patternName + ': ' + sig.evidence,
        detail: examplesText.trim(),
        action: sig.action ?? sig.evidence,
        agentPrompt: formulaFor(sig.type)?.prompt,
        _loopType: sig.type,
        trigger: sig.trigger,
        steps: sig.steps,
        stepsTotal: sig.stepsTotal,
        range: sig.range,
      })
    })
  })

  // ── Cross-session insights ──────────────────────────────────────────────────

  const crossSessions = allSessions ?? sessions
  if (crossSessions.length >= 3) {
    // Files correlated with agent difficulties
    const fileStats: Record<string, { total: number; problems: number }> = {}
    for (const sess of crossSessions) {
      const hasProblems = (sess.errors ?? 0) > 0 || (sess.loopSignals?.length ?? 0) > 0
      const files = [...new Set([...sess.filesRead, ...sess.filesChanged, ...sess.filesSearched])]
      for (const f of files) {
        if (!fileStats[f]) fileStats[f] = { total: 0, problems: 0 }
        fileStats[f].total++
        if (hasProblems) fileStats[f].problems++
      }
    }
    const troubleFiles = Object.entries(fileStats)
      .filter(([, v]) => v.total >= 3 && v.problems / v.total >= 0.6)
      .sort((a, b) => b[1].problems - a[1].problems)
      .slice(0, 4)
    if (troubleFiles.length > 0) {
      const names = troubleFiles.map(([f]) => f.split('/').pop() || f)
      insights.push({
        severity: 'warning', category: 'efficiency',
        helpId: 'help-files-repeated',
        title: plural(troubleFiles.length, 'file') + (troubleFiles.length === 1 ? ' appears' : ' appear') + ' in most traces with errors or loops',
        trigger: (troubleFiles.length === 1 ? 'The file below was' : 'Each file below was') + ' read, searched or changed in 3+ traces,'
          + ' and 60%+ of those traces had an error or a signal.',
        detail: troubleFiles.map(([f, v]) =>
          (f.split('/').pop() || f) + ': ' + v.problems + '/' + v.total + ' traces had issues'
        ).join('\n'),
        action: 'These files appear frequently alongside agent difficulties: ' + names.join(', ') + '. '
          + 'They may have conflicting constraints, be poorly documented for the agent, or be referenced '
          + 'with inconsistent paths. Consider adding a brief description of their role to your '
          + 'instruction files so the agent has reliable context before touching them.',
      })
    }

    // Cache hit rate trend
    const recentN = Math.min(crossSessions.length, 8)
    const recent = crossSessions.slice(-recentN)
    const older = crossSessions.slice(0, -recentN)
    if (older.length >= 3) {
      const avgRecent = recent.reduce((s, sess) => s + sess.cacheHitRate, 0) / recent.length
      const avgOlder = older.reduce((s, sess) => s + sess.cacheHitRate, 0) / older.length
      const drop = avgOlder - avgRecent
      if (drop > 0.15 && avgOlder > 0.3) {
        insights.push({
          severity: 'warning', category: 'efficiency',
          helpId: 'help-cache-rate',
          title: 'Cache reuse declining: ' + (avgOlder * 100).toFixed(0) + '% → ' + (avgRecent * 100).toFixed(0) + '%',
          detail: 'The average share of context reused from the cache dropped ' + (drop * 100).toFixed(0)
            + ' points over your last ' + recentN + ' traces.',
          trigger: 'Your last ' + recentN + ' traces reused ' + (avgRecent * 100).toFixed(0) + '% of their context from the cache on average,'
            + ' down from ' + (avgOlder * 100).toFixed(0) + '% in the traces before them.'
            + ' Reused context costs much less than fresh context, so a drop raises cost.'
            + ' Flagged on a drop of more than 15 points from a starting point above 30%.',
          action: 'Cache hit rate drops when the stable prefix of your prompts changes. '
            + 'Recent changes to your instruction files (CLAUDE.md, .agent.md, system prompt) '
            + 'may be invalidating cached context. Keep static content at the top of prompts '
            + 'and avoid putting dynamic data (timestamps, file counts) in instructions.',
        })
      }
    }
  }

  // ── Global efficiency insights ──────────────────────────────────────────────

  if (eff.toolDefWaste > 0.25) {
    insights.push({
      severity: 'warning', category: 'efficiency',
      helpId: 'help-tool-overhead',
      title: 'Tool definitions consuming ~' + (eff.toolDefWaste * 100).toFixed(0) + '% of context',
      detail: 'A significant portion of each prompt is spent describing available tool schemas to the model.',
      action: 'Use tool restrictions in your .agent.md files with "tools:" to limit which tools are available.',
      trigger: 'Descriptions of the available tools take up about ' + (eff.toolDefWaste * 100).toFixed(0) + '% of what is sent to the model,'
        + ' across every recorded call rather than one step in particular.'
        + ' They are sent with every call, whether the tools are used or not.'
        + ' Flagged above 25%.',
    })
  }

  if (eff.totalLlmCalls > 3 && eff.cacheHitRate < 0.5) {
    // Inside one trace, the calls that re-processed the most input are where the rate went.
    const one = sessions.length === 1 ? sessions[0].timeline ?? [] : []
    const worst = one
      .map((e, i) => ({ e, i, uncached: Math.max(0, (e.inputTokens ?? 0) - (e.cacheReadTokens ?? 0)) }))
      .filter(x => x.e.type === 'llm' && x.uncached > 0)
      .sort((a, b) => b.uncached - a.uncached)
      .slice(0, 5)
    insights.push({
      severity: 'warning', category: 'efficiency',
      helpId: 'help-cache-rate',
      title: 'Low cache reuse (' + (eff.cacheHitRate * 100).toFixed(0) + '%)',
      detail: 'Less than half of the tokens sent to the model were reused from the cache.',
      action: 'Cache works best when the beginning of the prompt stays stable across turns. Keep static content at the top of your prompts.',
      trigger: (eff.cacheHitRate * 100).toFixed(0) + '% of the ' + eff.totalInputTokens.toLocaleString() + ' tokens sent to the model across '
        + plural(eff.totalLlmCalls, 'turn') + ' were reused from the cache.'
        + ' Reusing costs much less than processing the same tokens fresh.'
        + ' Flagged under 50% once there are more than 3 turns.'
        + (worst.length > 0 ? ' The calls below processed the most tokens fresh.' : ''),
      ...capSteps(worst.map(({ e, i, uncached }) => evidenceStep(one, i,
        uncached.toLocaleString() + ' of ' + (e.inputTokens ?? 0).toLocaleString() + ' tokens sent were not reused from the cache'))),
    })
  }

  const severityOrder: Record<string, number> = { 'loop-critical': 0, 'loop-warning': 1, 'warning': 2, 'info': 3 }
  insights.sort((a, b) => {
    const aIdx = a.sessionIdx ?? -1, bIdx = b.sessionIdx ?? -1
    if (aIdx !== bIdx) return bIdx - aIdx
    return (severityOrder[a.severity] ?? 4) - (severityOrder[b.severity] ?? 4)
  })

  return insights
}

// ── InsightCard ───────────────────────────────────────────────────────────────

// Loop insights get the exact same pictogram as the Signals column/cell for their pattern type
// (via _loopType) instead of a generic ↺ — same struggle pattern, same glyph, wherever it shows
// up. Non-loop (efficiency) insights keep the plain ⚠/ℹ they always had; only loop severities
// have a per-type icon to draw.
export function InsightIcon({ ins, size = 'md' }: { ins: Insight; size?: 'sm' | 'md' }) {
  if (ins.severity.startsWith('loop')) {
    const iconType = ins._loopType ? LOOP_SIGNAL_ICON_TYPE[ins._loopType] : undefined
    if (iconType && SIGNAL_ICON[iconType]) {
      return <SignalBadge type={iconType} severity={ins.severity === 'loop-critical' ? 'critical' : 'warning'} size={size} />
    }
    return <IconWarning size={size === 'sm' ? 10 : 12} />
  }
  return ins.severity === 'warning' ? <IconWarning size={size === 'sm' ? 10 : 12} /> : <IconInfo size={size === 'sm' ? 10 : 12} />
}

export function InsightCard({ ins, isIgnored, sessions, timeline, stepNumber, onShowSteps, compact = false }: {
  ins: Insight; isIgnored: boolean; sessions: SessionSummaryCard[]
  /** Set when the card sits inside an expanded trace: the loaded timeline, its waterfall step
   *  numbers, and a way to jump there — each listed step then links into the waterfall. */
  timeline?: TimelineEntry[]
  stepNumber?: (timelineIndex: number) => number | undefined
  onShowSteps?: (ins: Insight, focusIndex?: number) => void
  /** The expanded trace's version: the title and the action, with a link to the steps in the
   *  waterfall. What to tell the agent, the examples and why it fired open on "Details". */
  compact?: boolean
}) {
  // A session-wide insight (no sessionIdx) still belongs to the one session when the card sits
  // inside an expanded trace, so its evidence can be priced against that session's model.
  const session = ins.sessionIdx !== undefined ? sessions[ins.sessionIdx] : (sessions.length === 1 ? sessions[0] : undefined)
  const titleTraceMatch = ins.title.match(/^\[Trace\s+\d+\]\s*(.*)$/)
  const insightTitle = titleTraceMatch ? titleTraceMatch[1] : ins.title
  const sessionTimestamp = session ? formatSessionTime(session) : ''
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)

  function buildClipboardPrompt(): string {
    const lines: string[] = [
      "I'm using an AI coding agent and the following issue was detected in my trace.",
      'Please explain what\'s happening and suggest specific improvements to my workflow or prompt.',
      '',
      '--- Trace context ---',
    ]
    if (session) {
      lines.push('Trace ID: ' + session.sessionId)
      lines.push(sessionTimestamp + ' · ' + getAgentSourceLabel(session.source))
      if (session.userRequest && session.userRequest !== '[trace in progress]')
        lines.push('Task: "' + session.userRequest + '"')
    } else {
      lines.push('Across traces')
    }
    lines.push('', '--- Insight ---', insightTitle)
    if (ins.detail) lines.push('', ins.detail)
    if (session) {
      lines.push('', '--- Trace data ---')
      const topTools = Object.entries(session.toolCounts ?? {})
        .sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([t, n]) => t + ' ×' + n).join(', ')
      if (topTools) lines.push('Top tools: ' + topTools)
      if (session.filesChanged.length > 0)
        lines.push('Files changed: ' + session.filesChanged.slice(0, 5).join(', '))
      const errors = session.timeline.filter(e => e.isError && e.errorMessage).slice(0, 3)
      if (errors.length > 0)
        lines.push('Errors:\n' + errors.map(e => '  - ' + (e.errorMessage ?? '').slice(0, 120)).join('\n'))
      lines.push('Stats: ' + session.totalLlmCalls + ' LLM calls · ' + session.totalToolCalls + ' tool calls · '
        + (session.cacheHitRate * 100).toFixed(0) + '% cache hit')
    }
    // A loop signal's clipboard text leads with the instruction written for the agent, so what
    // lands in the session is something it can act on; the trace context follows as evidence.
    // The person-facing action (what *you* do) stays on the card and in Help.
    lines.push(...evidenceClipboardLines(ins))
    if (ins.agentPrompt) {
      return [ins.agentPrompt, '', '--- What TraceRoost detected ---', ...lines.slice(3)].join('\n')
    }
    lines.push('', '--- Recommended action ---', ins.action)
    return lines.join('\n')
  }

  function handleCopy() {
    navigator.clipboard.writeText(buildClipboardPrompt()).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div class={clsx('insight-card', 'insight-' + ins.severity, compact && 'compact')} style={isIgnored ? 'opacity:0.55' : ''}>
      {/* Header: icon + title + ignore button */}
      <div class="insight-header" style="align-items:flex-start;margin-bottom:4px">
        <span class="insight-icon" style="margin-top:1px"><InsightIcon ins={ins} /></span>
        <span class="insight-title" style="flex:1">{insightTitle}</span>
        <button
          class="insight-ignore-btn"
          title="Copy prompt to clipboard"
          onClick={handleCopy}
          style={copied ? 'color:var(--accent)' : ''}
        >{copied ? '✓ Copied' : 'Copy'}</button>
        {isIgnored ? (
          <button class="insight-restore-btn" title="Restore" onClick={() => ignoredInsightKeys.delete(ins.title)}>Restore</button>
        ) : (
          <button class="insight-ignore-btn" title="Ignore" onClick={() => ignoredInsightKeys.add(ins.title)}>Ignore</button>
        )}
      </div>
      {/* Action */}
      <div class="insight-action" style={compact ? 'margin-bottom:4px' : 'margin-bottom:8px'}>
        <span class="insight-action-label">
          Action
          {ins.helpId && HELP_WHY[ins.helpId] && (
            <span tabIndex={0} aria-label={`Why: ${HELP_WHY[ins.helpId]}`} data-tip={HELP_WHY[ins.helpId]} style="margin-left:4px;cursor:help;opacity:0.55;font-size:11px">ⓘ</span>
          )}:
        </span>{' '}
        <span style="white-space:pre-wrap">{ins.action}</span>
      </div>
      {compact && (() => {
        const loaded = !!timeline && timeline.length > 0
        const total = ins.stepsTotal ?? ins.steps?.length ?? 0
        const canShowSteps = !!onShowSteps && loaded && hasEvidence(ins)
        const hasMore = !!ins.agentPrompt || !!ins.detail || !!ins.trigger || (ins.steps?.length ?? 0) > 0 || !!ins.range || ins.category === 'loop'
        if (!canShowSteps && !hasMore) return null
        return (
          <div class="insight-compact-links">
            {canShowSteps && (
              <button type="button" class="link-btn" onClick={e => { e.stopPropagation(); onShowSteps!(ins) }}>
                Show {total > 0 ? total + ' step' + (total === 1 ? '' : 's') : 'steps'} in waterfall
              </button>
            )}
            {hasMore && (
              <button type="button" class="link-btn" aria-expanded={open} onClick={e => { e.stopPropagation(); setOpen(o => !o) }}>
                {open ? 'Hide details' : 'Details'}
              </button>
            )}
          </div>
        )
      })()}
      {(!compact || open) && <>
        {ins.agentPrompt && (
          <div class="insight-action" style="margin-bottom:8px">
            <span class="insight-action-label" title="Copy puts this on the clipboard, with the trace's evidence under it">Tell the agent:</span>{' '}
            <span style="white-space:pre-wrap;font-style:italic">{ins.agentPrompt}</span>
          </div>
        )}
        {ins.detail && <div class="insight-detail" style="white-space:pre-wrap">{ins.detail}</div>}
        {/* In the compact card the waterfall link sits above, so the evidence doesn't repeat it. */}
        <InsightEvidence ins={ins} timeline={timeline} model={session?.model} stepNumber={stepNumber} onShowSteps={compact ? undefined : onShowSteps} />
      </>}
    </div>
  )
}

function IgnoredSection({ insights, sessions }: { insights: Insight[]; sessions: SessionSummaryCard[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div style="margin-top:12px">
      <h3 style="margin:28px 0 12px;font-size:13px;color:var(--muted)">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
          style="font:inherit;color:inherit;background:none;border:0;padding:0;display:flex;align-items:center;gap:8px;cursor:pointer"
        >
          <span aria-hidden="true">{open ? '▼' : '▶'}</span>
          IGNORED ({insights.length})
        </button>
      </h3>
      {open && insights.map(ins => <InsightCard key={ins.title} ins={ins} isIgnored={true} sessions={sessions} />)}
    </div>
  )
}

// ── Insights panel ───────────────────────────────────────────────────────────

export function Insights() {
  const filter = insightFilter.value
  const ignored = ignoredInsightKeys.value
  const allSessions = filteredSessions.value
  const hasAny = (sessionSummary.value?.sessions?.length ?? 0) > 0

  if (!allSessions.length) {
    return <div id="insights-content"><div class="empty-state">{hasAny ? 'No traces match the active filters.' : 'No traces recorded yet.'}</div></div>
  }

  const displaySummary = buildDisplaySummary(allSessions)
  const allInsights = generateInsights(displaySummary, allSessions)

  let loopCount = 0
  let effCount = 0
  const active: Insight[] = []
  const ignoredList: Insight[] = []

  for (const insight of allInsights) {
    const isIgnored = ignored.has(insight.title)
    if (!isIgnored) {
      if (insight.category === 'loop') loopCount++
      if (insight.category === 'efficiency') effCount++
    }
    if (filter === 'all' || insight.category === filter) {
      if (isIgnored) ignoredList.push(insight)
      else active.push(insight)
    }
  }

  const sessions = displaySummary.sessions
  const takeaways = summarizeTakeaways(active)
  const scopeLabel = insightScopeLabel(filter)

  return (
    <div id="insights-content">
      <div style="font-size:11px;color:var(--muted);padding:6px 10px;margin-bottom:12px;border-left:2px solid var(--border)">
        <strong>Insights are based on general heuristics and may include false positives. Review suggestions carefully and consider your specific context before making changes.</strong>
      </div>
      <div style="padding:12px 16px;margin:0 0 16px;border-radius:6px;border:1px solid var(--border);background:var(--vscode-editorWidget-background,var(--bg));font-size:12px">
        <div class="section-label">Key Takeaways</div>
        {active.length > 0 ? (
          <ul style="margin:0;padding:0 0 0 16px;list-style:disc">
            {takeaways.loopCount > 0 && (
              <li style="margin-bottom:2px">
                {takeaways.loopCount} signal{takeaways.loopCount > 1 ? 's' : ''} detected
              </li>
            )}
            {takeaways.hasContextBloat && (
              <li style="margin-bottom:2px">Context bloat detected: the tokens sent to the model grow significantly across turns</li>
            )}
            {takeaways.hasCacheIssue && (
              <li style="margin-bottom:2px">Low cache reuse: context is being processed fresh instead of reused from the cache</li>
            )}
            {takeaways.hasToolIssue && (
              <li style="margin-bottom:2px">Tool inefficiency detected</li>
            )}
            {takeaways.hasRepeatedOperations && (
              <li style="margin-bottom:2px">Repeated file or search operations detected</li>
            )}
          </ul>
        ) : (
          <div style="color:var(--vscode-testing-iconPassed,#4caf50)">✓ {noActiveTakeawayText(filter)}</div>
        )}
      </div>
      <div class="insight-filter-bar">
        {([
          { key: 'all', label: 'All', badge: loopCount + effCount },
          { key: 'loop', label: 'Loops', badge: loopCount },
          { key: 'efficiency', label: 'Inefficiencies', badge: effCount },
        ] as Array<{ key: InsightFilter; label: string; badge: number }>).map(p => (
          <button
            key={p.key}
            class={clsx('insight-filter-pill', { active: filter === p.key })}
            onClick={() => { insightFilter.value = p.key }}
          >
            {p.label}
            {p.badge > 0 && <span class="insight-filter-badge">{p.badge}</span>}
          </button>
        ))}
      </div>

      {active.length > 0 ? (
        <>
          <div style="font-size:11px;color:var(--muted);margin-bottom:12px">
            {active.length} insight{active.length !== 1 ? 's' : ''}, newest traces first
          </div>
          {active.map(ins => <InsightCard key={ins.title} ins={ins} isIgnored={false} sessions={sessions} />)}
        </>
      ) : ignoredList.length > 0 ? (
        <div class="insight-card insight-success">
          <div class="insight-header"><span class="insight-icon">✓</span><span class="insight-title">All {scopeLabel} addressed or ignored</span></div>
          <div class="insight-detail">New ones will appear as your trace data changes.</div>
        </div>
      ) : (
        <div class="insight-card insight-success">
          <div class="insight-header"><span class="insight-icon">✓</span><span class="insight-title">No {scopeLabel} detected</span></div>
          <div class="insight-detail">Token usage, cache rates, and trace patterns look reasonable.</div>
        </div>
      )}

      {ignoredList.length > 0 && <IgnoredSection insights={ignoredList} sessions={sessions} />}
    </div>
  )
}
