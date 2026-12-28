/**
 * Claude Code's background model calls: the ones it makes outside any turn, such as the prompt
 * suggestion it computes after each turn ends. Their `claude_code.llm_request` span says
 * `llm_request.context: standalone` and names its purpose in `query_source_safe`
 * (`prompt_suggestion`), and no `claude_code.interaction` span ever covers it.
 *
 * spanSummarizer used to synthesize an interaction for such a call, as if its root were late, and
 * the resulting row had no prompt ("[prompt redacted]") and was never stored or sent to Cloud. Its
 * tokens are real, though (each suggestion re-reads the whole conversation from the cache), so
 * each call is folded into the turn it follows instead: the latest OTel turn of the same Claude
 * session that started before it. There it is one `background` step (shown in the waterfall as
 * BG), its tokens count in the turn's totals and its cost, and it is stored and forwarded with it.
 */

import type { Span } from './types'
import type { SessionSummaryCard, TimelineEntry } from './summarizers/summarizerTypes'
import { claudeTokenCounts, getAttrInt, getAttrStr, getGenAiModel, nanoToMs } from './summarizers/helpers'

export function isClaudeBackgroundCall(span: Span): boolean {
  return span.name === 'claude_code.llm_request' && getAttrStr(span, 'llm_request.context') === 'standalone'
}

/** What the call was for, as a step label: "Prompt suggestion", or its source in words. */
export function backgroundPurpose(span: Span): string {
  const source = getAttrStr(span, 'query_source_safe')
  if (source === 'prompt_suggestion') return 'Prompt suggestion'
  if (!source) return 'Background call'
  const words = source.replace(/[_-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export interface ClaudeBackgroundCall {
  traceId: string
  claudeSessionId: string
  startMs: number
  entry: TimelineEntry
}

export function toBackgroundCall(span: Span): ClaudeBackgroundCall {
  const { input, output, cacheRead, cacheCreate } = claudeTokenCounts(span)
  const startMs = nanoToMs(span.startTime)
  const endMs = nanoToMs(span.endTime)
  const isError = span.status?.code === 2
  const model = getGenAiModel(span)
  return {
    traceId: span.traceId || '',
    claudeSessionId: getAttrStr(span, 'session.id'),
    startMs,
    entry: {
      type: 'background',
      spanId: span.spanId,
      label: backgroundPurpose(span),
      model: model || undefined,
      inputTokens: input + cacheRead + cacheCreate,
      outputTokens: output,
      cacheReadTokens: cacheRead || undefined,
      cacheCreateTokens: cacheCreate || undefined,
      requestId: getAttrStr(span, 'request_id') || undefined,
      ttft: getAttrInt(span, 'ttft_ms') || undefined,
      durationMs: getAttrInt(span, 'duration_ms') || Math.max(0, endMs - startMs),
      isError,
      errorMessage: isError ? (span.status?.message || undefined) : undefined,
      timestamp: startMs > 0 ? new Date(startMs).toISOString() : '',
    },
  }
}

/** The traces made only of background calls: no turn of their own, so no card is built for them. */
export function backgroundOnlyTraceIds(spansByTraceId: Record<string, Span[]>): Set<string> {
  const out = new Set<string>()
  for (const [traceId, spans] of Object.entries(spansByTraceId)) {
    const claude = spans.filter(s => s.name.startsWith('claude_code.'))
    if (claude.length > 0 && claude.every(isClaudeBackgroundCall)) out.add(traceId)
  }
  return out
}

/**
 * Folds each call into the latest Claude OTel turn of its session that started before it, and
 * returns the calls no such turn was found for (its turn has left the span window, say). The turn
 * records the call's trace in `absorbedTraceIds`, so a live pass for that trace re-saves the turn.
 */
export function foldClaudeBackgroundCalls(cards: SessionSummaryCard[], calls: ClaudeBackgroundCall[]): ClaudeBackgroundCall[] {
  const turnsBySession = new Map<string, SessionSummaryCard[]>()
  for (const card of cards) {
    if (card.source !== 'claude_code' || card.dataSource !== 'otel' || !card.claudeSessionId) continue
    const list = turnsBySession.get(card.claudeSessionId)
    if (list) list.push(card)
    else turnsBySession.set(card.claudeSessionId, [card])
  }
  const unplaced: ClaudeBackgroundCall[] = []
  for (const call of [...calls].sort((a, b) => a.startMs - b.startMs)) {
    let turn: SessionSummaryCard | undefined
    let turnStart = -Infinity
    for (const card of turnsBySession.get(call.claudeSessionId) ?? []) {
      const start = Date.parse(card.startTime)
      if (start <= call.startMs && start > turnStart) { turn = card; turnStart = start }
    }
    if (!turn) { unplaced.push(call); continue }
    const e = call.entry
    turn.timeline = [...turn.timeline, e]
    turn.inputTokens += e.inputTokens ?? 0
    turn.outputTokens += e.outputTokens ?? 0
    turn.cacheReadTokens += e.cacheReadTokens ?? 0
    turn.cacheCreateTokens += e.cacheCreateTokens ?? 0
    turn.cacheHitRate = turn.inputTokens > 0 ? turn.cacheReadTokens / turn.inputTokens : 0
    turn.absorbedTraceIds = [...(turn.absorbedTraceIds ?? []), call.traceId]
  }
  return unplaced
}
