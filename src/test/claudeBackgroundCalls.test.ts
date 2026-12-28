import * as assert from 'assert'
import { summarizeSpans, summarizeTraces } from '../spanSummarizer'
import { backgroundPurpose } from '../claudeBackgroundCalls'
import { calcSessionCostUsd, calcTokenCostUsd } from '../pricing'
import { Span } from '../types'

// Claude Code 2.1.340: after each turn, a prompt-suggestion call with no parent and no interaction.
const attr = (key: string, value: string | number) =>
  typeof value === 'number' ? { key, value: { intValue: value } } : { key, value: { stringValue: value } }
const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
const T0 = Date.parse('2026-12-27T16:00:00.000Z')
const SID = 'e393dde8-claude-session'

function turn(traceId: string, startMs: number, endMs: number): Span[] {
  const root = traceId + '-root'
  return [
    { traceId, spanId: root, name: 'claude_code.interaction', startTime: ns(startMs), endTime: ns(endMs), attributes: [attr('user_prompt', 'fix it'), attr('session.id', SID)] },
    {
      traceId, spanId: traceId + '-llm', parentSpanId: root, name: 'claude_code.llm_request', startTime: ns(startMs + 100), endTime: ns(endMs - 100),
      attributes: [attr('session.id', SID), attr('model', 'claude-opus-5-5'), attr('llm_request.context', 'interaction'),
        attr('input_tokens', 10), attr('output_tokens', 200), attr('cache_read_tokens', 100_000), attr('cache_creation_tokens', 500)],
    },
  ]
}

function suggestion(traceId: string, startMs: number, model = 'claude-opus-5-5'): Span {
  return {
    traceId, spanId: traceId + '-s', name: 'claude_code.llm_request', startTime: ns(startMs), endTime: ns(startMs + 900),
    attributes: [attr('session.id', SID), attr('model', model), attr('llm_request.context', 'standalone'), attr('query_source_safe', 'prompt_suggestion'),
      attr('input_tokens', 506), attr('output_tokens', 16), attr('cache_read_tokens', 253_821), attr('cache_creation_tokens', 667),
      attr('gen_ai.usage.input_tokens', 254_994), attr('duration_ms', 887)],
  }
}

suite('Claude background calls (prompt suggestions)', () => {
  const spans = () => [...turn('t1', T0, T0 + 60_000), suggestion('s1', T0 + 61_000), ...turn('t2', T0 + 120_000, T0 + 180_000), suggestion('s2', T0 + 181_000)]

  test('a suggestion is no row of its own: no synthesized "[prompt redacted]" trace', () => {
    const cards = summarizeSpans(spans()).sessions
    assert.deepStrictEqual(cards.map(c => c.traceId).sort(), ['t1', 't2'])
    assert.ok(!cards.some(c => c.sessionId.startsWith('synth-')))
    assert.ok(!cards.some(c => /redacted/.test(c.userRequest ?? '')))
  })

  test('each suggestion folds into the turn it follows: one BG step, its tokens in the totals, the call count unchanged', () => {
    const cards = summarizeSpans(spans()).sessions
    const t1 = cards.find(c => c.traceId === 't1')!
    const bg = t1.timeline.filter(e => e.type === 'background')
    assert.strictEqual(bg.length, 1)
    assert.strictEqual(bg[0].label, 'Prompt suggestion')
    assert.strictEqual(bg[0].inputTokens, 254_994)
    assert.strictEqual(t1.inputTokens, 100_510 + 254_994)
    assert.strictEqual(t1.cacheReadTokens, 100_000 + 253_821)
    assert.strictEqual(t1.outputTokens, 216)
    assert.strictEqual(t1.totalLlmCalls, 1)
    assert.deepStrictEqual(t1.absorbedTraceIds, ['s1'])
    // The second suggestion goes to the second turn, not the first.
    assert.deepStrictEqual(cards.find(c => c.traceId === 't2')!.absorbedTraceIds, ['s2'])
  })

  test('the turn\'s cost includes the suggestion, priced as its own call', () => {
    const t1 = summarizeSpans(spans()).sessions.find(c => c.traceId === 't1')!
    const expected = calcTokenCostUsd(10, 100_000, 500, 200, 'claude-opus-5-5') + calcTokenCostUsd(506, 253_821, 667, 16, 'claude-opus-5-5')
    assert.ok(Math.abs(calcSessionCostUsd(t1) - expected) < 1e-9, `${calcSessionCostUsd(t1)} vs ${expected}`)
  })

  test('a live pass for the suggestion\'s trace returns the turn it joined, so it is saved again', () => {
    const cards = summarizeTraces(spans(), ['s2'])
    assert.deepStrictEqual(cards.map(c => c.traceId), ['t2'])
    assert.strictEqual(cards[0].timeline.filter(e => e.type === 'background').length, 1)
  })

  test('a live pass for a turn keeps the suggestion already folded into it', () => {
    const cards = summarizeTraces(spans(), ['t1'])
    assert.deepStrictEqual(cards.map(c => c.traceId), ['t1'])
    assert.deepStrictEqual(cards[0].absorbedTraceIds, ['s1'])
  })

  test('a suggestion with no turn in the window is listed as a background span', () => {
    const result = summarizeSpans([suggestion('lonely', T0)])
    assert.deepStrictEqual(result.sessions, [])
    assert.ok(result.backgroundSpans.some(b => b.purpose === 'Prompt suggestion' && b.inputTokens === 254_994))
  })

  test('an ordinary orphan Claude call (no interaction yet) still gets its in-progress root', () => {
    const inProgress: Span = { ...suggestion('running', T0), attributes: [attr('session.id', SID), attr('llm_request.context', 'interaction'), attr('input_tokens', 5)] }
    const cards = summarizeSpans([inProgress]).sessions
    assert.strictEqual(cards.length, 1)
    assert.ok(cards[0].sessionId.startsWith('synth-'))
  })

  test('purpose labels', () => {
    const span = (source?: string): Span => ({ traceId: 'x', spanId: 'y', name: 'claude_code.llm_request', startTime: '0', endTime: '0', attributes: source ? [attr('query_source_safe', source)] : [] })
    assert.strictEqual(backgroundPurpose(span('prompt_suggestion')), 'Prompt suggestion')
    assert.strictEqual(backgroundPurpose(span('session_title')), 'Session title')
    assert.strictEqual(backgroundPurpose(span()), 'Background call')
  })
})
