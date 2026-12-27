import * as assert from 'assert'
import './domShim'
import { weekGlance, weekGlanceText } from '../../../media/src/weekGlance'
import type { SessionSummaryCard } from '../../../media/src/types'

const fmt = (v: number) => `$${v.toFixed(2)}`
const NOW = Date.UTC(2026, 11, 27, 12)
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

function trace(i: number, iso: string, model = 'claude-sonnet-4-5', source = 'claude_code'): SessionSummaryCard {
  return {
    sessionId: `s${i}`, traceId: `t${i}`, source, workspace: '/r', model,
    inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheCreateTokens: 0, cacheHitRate: 0,
    startTime: iso, totalLlmCalls: 3, errors: 0, loopSignals: [],
  } as unknown as SessionSummaryCard
}

suite('media — Traces: the week at a glance', () => {
  test('sums the last 7 days and compares with the 7 days before when both are loaded', () => {
    const sessions = [
      trace(1, daysAgo(1)), trace(2, daysAgo(2)), trace(3, daysAgo(3)),
      trace(4, daysAgo(9)),
      trace(5, daysAgo(20)), // reaches back past the previous week, so it is comparable
    ]
    const g = weekGlance(sessions, false, NOW)!
    assert.ok(g)
    assert.strictEqual(g.traces, 3)
    assert.ok(g.cost > 0)
    // Three identical traces against one: three times the cost, "up 200%".
    assert.strictEqual(g.change, 'up 200%')
    assert.ok(Math.abs((g.previousCost ?? 0) * 3 - g.cost) < 1e-9)
  })

  test('leaves the comparison out when the loaded traces stop inside the previous week', () => {
    const sessions = [trace(1, daysAgo(1)), trace(2, daysAgo(8))]
    const g = weekGlance(sessions, false, NOW)!
    assert.strictEqual(g.change, null)
    assert.strictEqual(g.previousCost, null)
    assert.ok(!weekGlanceText(g, fmt).includes('before'))
  })

  test('says nothing when the loaded traces do not cover the whole week', () => {
    assert.strictEqual(weekGlance([trace(1, daysAgo(1)), trace(2, daysAgo(3))], false, NOW), null)
  })

  test('a short history is complete, not cut off, once every trace on record is loaded', () => {
    const g = weekGlance([trace(1, daysAgo(1)), trace(2, daysAgo(3))], true, NOW)!
    assert.ok(g)
    assert.strictEqual(g.traces, 2)
    // Nothing the week before, so there is no percentage to print.
    assert.strictEqual(g.change, null)
  })

  test('says nothing when no trace in the last 7 days has a price', () => {
    assert.strictEqual(weekGlance([trace(1, daysAgo(1), 'no-such-model-xyz')], true, NOW), null)
    assert.strictEqual(weekGlance([trace(1, daysAgo(10))], true, NOW), null)
  })

  test('an unpriced trace counts as a trace, not toward cost or the top model', () => {
    const g = weekGlance([trace(1, daysAgo(1)), trace(2, daysAgo(2), 'no-such-model-xyz')], true, NOW)!
    assert.strictEqual(g.traces, 2)
    assert.strictEqual(g.topModel?.model, 'claude-sonnet-4-5')
    assert.strictEqual(g.topModel?.share, 1)
  })

  test('names a top model only when it has at least half the cost', () => {
    const split = [trace(1, daysAgo(1), 'claude-sonnet-4-5'), trace(2, daysAgo(1), 'gpt-5', 'codex')]
    const g = weekGlance(split, true, NOW)!
    const share = g.topModel?.share ?? 0
    assert.ok(g.topModel === null || share >= 0.5)
  })

  test('the line reads as one plain sentence with its numbers', () => {
    const text = weekGlanceText({ cost: 42.1, traces: 86, change: 'up 18%', previousCost: 35.7, topModel: { model: 'claude-sonnet-4-5', share: 0.64 } }, fmt)
    assert.strictEqual(text, '$42.10 over the last 7 days across 86 traces, up 18% from the 7 days before ($35.70). 64% of it on claude-sonnet-4-5.')
    const flat = weekGlanceText({ cost: 10, traces: 1, change: 'about the same', previousCost: 9.8, topModel: null }, fmt)
    assert.strictEqual(flat, '$10.00 over the last 7 days across 1 trace, about the same as the 7 days before ($9.80).')
    assert.ok(!text.includes('\u2014') && !flat.includes('\u2014'))
  })
})
