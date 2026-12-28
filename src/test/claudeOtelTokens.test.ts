import * as assert from 'assert'
import { summarizeSpans } from '../spanSummarizer'
import { claudeTokenCounts } from '../summarizers/helpers'
import { calcSessionCostUsd, calcTokenCostUsd } from '../pricing'
import { Span } from '../types'

// Claude Code 2.1.340 sends both its own token counts and the GenAI semconv ones, and the semconv
// input count includes the cache: 506 uncached + 253,821 read + 667 written = 254,994.
const attr = (key: string, value: string | number) =>
  typeof value === 'number' ? { key, value: { intValue: value } } : { key, value: { stringValue: value } }

function llmRequest(spanId: string, parentSpanId: string | undefined, a: Record<string, string | number>): Span {
  return {
    traceId: 'claude-tokens', spanId, parentSpanId, name: 'claude_code.llm_request',
    startTime: '1700000000000000000', endTime: '1700000001000000000',
    attributes: Object.entries(a).map(([k, v]) => attr(k, v)),
  }
}

const V2_1_340 = {
  model: 'claude-opus-5-5', 'gen_ai.request.model': 'claude-opus-5-5',
  input_tokens: 506, output_tokens: 16, cache_read_tokens: 253_821, cache_creation_tokens: 667,
  'gen_ai.usage.input_tokens': 254_994, 'gen_ai.usage.output_tokens': 16,
  'gen_ai.usage.cache_read.input_tokens': 253_821, 'gen_ai.usage.cache_write.input_tokens': 667,
}

suite('Claude OTel token counts', () => {
  test('2.1.340: the uncached input is Claude\'s own input_tokens, not the cache-inclusive semconv count', () => {
    const t = claudeTokenCounts(llmRequest('a', undefined, V2_1_340))
    assert.deepStrictEqual(t, { input: 506, output: 16, cacheRead: 253_821, cacheCreate: 667 })
  })

  test('only the semconv count: its cache is taken back out', () => {
    const t = claudeTokenCounts(llmRequest('b', undefined, {
      'gen_ai.usage.input_tokens': 254_994, 'gen_ai.usage.output_tokens': 16,
      'gen_ai.usage.cache_read.input_tokens': 253_821, cache_creation_tokens: 667,
    }))
    assert.strictEqual(t.input, 506)
  })

  test('older Claude Code (no semconv attributes) reads as before', () => {
    const t = claudeTokenCounts(llmRequest('c', undefined, { input_tokens: 506, output_tokens: 16, cache_read_tokens: 253_821, cache_creation_tokens: 667 }))
    assert.deepStrictEqual(t, { input: 506, output: 16, cacheRead: 253_821, cacheCreate: 667 })
  })

  test('a 2.1.340 turn: its input counts the cache once, and its cost prices only 506 tokens at the input rate', () => {
    const root: Span = {
      traceId: 'claude-tokens', spanId: 'root', name: 'claude_code.interaction',
      startTime: '1700000000000000000', endTime: '1700000002000000000', attributes: [attr('user_prompt', 'fix it')],
    }
    const card = summarizeSpans([root, llmRequest('call', 'root', V2_1_340)]).sessions[0]
    assert.strictEqual(card.inputTokens, 254_994)
    assert.strictEqual(card.cacheReadTokens, 253_821)
    assert.strictEqual(card.cacheCreateTokens, 667)
    const entry = card.timeline.find(e => e.type === 'llm')!
    assert.strictEqual(entry.inputTokens, 254_994)
    const expected = calcTokenCostUsd(506, 253_821, 667, 16, 'claude-opus-5-5')
    assert.ok(expected > 0, 'claude-opus-5-5 is priced')
    assert.ok(Math.abs(calcSessionCostUsd(card) - expected) < 1e-9, `${calcSessionCostUsd(card)} vs ${expected}`)
  })
})
