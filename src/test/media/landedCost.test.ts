import * as assert from 'assert'
import { landedCost } from '../../../media/src/landedCost'
import { calcSessionCost } from '../../../media/src/sessionMetrics'
import type { GitOutcome } from '../../../media/src/types'
import { makeCard } from './fixtures'

const out = (overall: GitOutcome['overall']): GitOutcome => ({ overall, files: {}, reason: '' })

suite('landedCost: cost per landed trace', () => {
  const cards = [
    makeCard({ sessionId: 'm', source: 'claude_code', model: 'claude-sonnet-4-5', inputTokens: 100_000, outputTokens: 2_000 }),
    makeCard({ sessionId: 'c', source: 'claude_code', model: 'claude-sonnet-4-5', inputTokens: 50_000, outputTokens: 1_000 }),
    makeCard({ sessionId: 'q', source: 'codex', model: 'gpt-5.1', inputTokens: 80_000, outputTokens: 1_000 }),
    makeCard({ sessionId: 'x', source: 'cursor', model: 'cursor-agent', inputTokens: 0, outputTokens: 0 }),
  ]
  const outcomes = { m: out('merged'), c: out('committed'), q: out('abandoned') }

  test('all priced cost over merged-or-committed traces; merged alone for per merged', () => {
    const r = landedCost(cards, outcomes)
    const cost = ['m', 'c', 'q'].map(id => calcSessionCost(cards.find(c => c.sessionId === id)!).totalUsd).reduce((a, b) => a + b, 0)
    assert.strictEqual(r.total.landed, 2)
    assert.strictEqual(r.total.merged, 1)
    assert.ok(Math.abs(r.total.costUsd - cost) < 1e-9)
    assert.ok(Math.abs(r.total.perLanded! - cost / 2) < 1e-9)
    assert.ok(Math.abs(r.total.perMerged! - cost) < 1e-9)
    assert.strictEqual(r.unpriced, 1, 'the unpriced cursor trace is left out')
  })

  test('rows by agent and by model, most landed first; nothing landed reads as no figure', () => {
    const r = landedCost(cards, outcomes)
    assert.deepStrictEqual(r.byAgent.map(a => [a.key, a.landed]), [['claude_code', 2], ['codex', 0]])
    assert.strictEqual(r.byAgent[1].perLanded, null)
    assert.deepStrictEqual(r.byModel.map(m => m.key), ['claude-sonnet-4-5', 'gpt-5.1'])
  })

  test('with no outcomes yet nothing has landed', () => {
    assert.strictEqual(landedCost(cards, {}).total.perLanded, null)
  })
})
