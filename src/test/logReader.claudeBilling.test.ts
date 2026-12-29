import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader } from '../logReader'
import { calcSessionCostUsd, lookupRates } from '../pricing'
import { claudeAdvisorCalls, claudeBilledModel, claudeMainThreadUsage, claudeUsageRows } from '../claudeUsageLines'
import { claudeOneHourCacheWrites } from '../claudeCacheTtl'
import { transcriptCostUsd } from '../spendGuard'

type Line = Record<string, unknown>

const user = (ts: string, text: string): Line => ({ type: 'user', cwd: '/w', timestamp: ts, message: { role: 'user', content: text } })
const assistant = (ts: string, id: string, requestId: string, model: string, usage: Line, extra: Line = {}): Line => ({
  type: 'assistant', cwd: '/w', timestamp: ts, requestId, uuid: `u-${id}-${requestId}-${ts}`,
  message: { id, role: 'assistant', model, usage, content: [{ type: 'text', text: 'ok' }] }, ...extra,
})

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

suite('Claude Code billing: fast mode, advisors, side-question replays', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-claude-billing-')) })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  const read = (lines: Line[]) => {
    const file = path.join(tmp, 's.jsonl')
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    return new LogReader().parseFile(file, 'claude')
  }

  test('a fast-mode call is priced at its model\'s fast rate, call by call', () => {
    const usage = { input_tokens: 10, output_tokens: 2000, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 4000, speed: 'fast' }
    const [result] = read([user('2026-12-21T10:00:00Z', 'go'), assistant('2026-12-21T10:00:03Z', 'm1', 'r1', 'claude-opus-4-8', usage)])
    const card = result.card
    assert.strictEqual(card.model, 'claude-opus-4-8-fast')
    const call = card.timeline.find(e => e.type === 'llm' && e.inputTokens)!
    assert.strictEqual(call.model, 'claude-opus-4-8-fast')
    const fast = lookupRates('claude-opus-4-8-fast')!
    const expected = (10 * fast.inputPerMTok + 2000 * fast.outputPerMTok + 30_000 * fast.cacheReadPerMTok + 4000 * fast.cacheWritePerMTok) / 1e6
    assert.ok(near(calcSessionCostUsd(card), expected), `got ${calcSessionCostUsd(card)}, expected ${expected}`)
  })

  test('claudeBilledModel drops a date suffix before adding -fast, and leaves standard calls alone', () => {
    assert.strictEqual(claudeBilledModel('claude-opus-4-8-20260501', { speed: 'fast' }), 'claude-opus-4-8-fast')
    assert.strictEqual(claudeBilledModel('claude-opus-4-8', { speed: 'standard' }), 'claude-opus-4-8')
    assert.strictEqual(claudeBilledModel('claude-opus-4-8', undefined), 'claude-opus-4-8')
  })

  test('an advisor the response consulted is billed on top, at the advisor\'s model', () => {
    const usage = {
      input_tokens: 100, output_tokens: 300, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0,
      iterations: [
        { type: 'message', input_tokens: 100, output_tokens: 300, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 },
        { type: 'advisor_message', model: 'claude-opus-5-6', input_tokens: 20_000, output_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      ],
    }
    const [result] = read([user('2026-12-21T12:00:00Z', 'advise'), assistant('2026-12-21T12:00:05Z', 'm1', 'r1', 'claude-sonnet-5-6', usage)])
    const card = result.card
    const advisor = card.timeline.find(e => e.label === 'Advisor')!
    assert.strictEqual(advisor.model, 'claude-opus-5-6')
    assert.strictEqual(advisor.inputTokens, 20_000)
    assert.strictEqual(card.outputTokens, 1800)
    const own = (100 * 2.00 + 300 * 10.00 + 10_000 * 0.10) / 1e6
    const adv = (20_000 * 4.00 + 1500 * 20.00) / 1e6
    assert.ok(near(calcSessionCostUsd(card), own + adv), `got ${calcSessionCostUsd(card)}`)
    assert.ok(near(transcriptCostUsd([JSON.stringify(assistant('2026-12-21T12:00:05Z', 'm1', 'r1', 'claude-sonnet-5-6', usage))]), own + adv))
  })

  test('an auto-compact copy with zeroed counters bills no advisor usage', () => {
    assert.deepStrictEqual(claudeAdvisorCalls({
      input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
      iterations: [{ type: 'advisor_message', model: 'claude-opus-5-6', input_tokens: 500, output_tokens: 50 }],
    }), [])
  })

  test('with advisor iterations, the 1-hour writes are the sum of the message iterations\' breakdowns', () => {
    const usage = {
      input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 9000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 4000 },
      iterations: [
        { type: 'message', cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 4000 } },
        { type: 'advisor_message', model: 'claude-opus-5-6', input_tokens: 1, output_tokens: 1 },
        { type: 'message', cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 4000 } },
      ],
    }
    assert.strictEqual(claudeOneHourCacheWrites(usage, 9000), 8000)
    // Without iterations the top-level breakdown stands, clamped to the total.
    assert.strictEqual(claudeOneHourCacheWrites({ cache_creation: { ephemeral_1h_input_tokens: 4000 } }, 3000), 3000)
  })

  test('a /btw sidechain line that replays a main-thread response under a new request id is not billed again', () => {
    const usage = { input_tokens: 10, output_tokens: 700, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 2000 }
    const parent = assistant('2026-12-21T14:00:05Z', 'm70', 'r70', 'claude-opus-5-6', usage)
    const replay = { ...assistant('2026-12-21T14:01:00Z', 'm70', 'r71', 'claude-opus-5-6', usage), isSidechain: true }
    const [result] = read([user('2026-12-21T14:00:00Z', 'main'), parent, replay])
    assert.strictEqual(result.card.outputTokens, 700)
    const rows = [parent, replay]
    assert.deepStrictEqual([...claudeUsageRows(rows, claudeMainThreadUsage(rows))], [0])
  })

  test('a sidechain response of its own is still billed, even under a reused message id', () => {
    const parent = assistant('2026-12-21T14:00:05Z', 'm70', 'r70', 'claude-opus-5-6', { input_tokens: 10, output_tokens: 700 })
    const own = { ...assistant('2026-12-21T14:01:00Z', 'm70', 'r71', 'claude-opus-5-6', { input_tokens: 99, output_tokens: 70 }), isSidechain: true }
    const rows = [parent, own]
    assert.deepStrictEqual([...claudeUsageRows(rows, claudeMainThreadUsage(rows))], [0, 1])
  })
})
