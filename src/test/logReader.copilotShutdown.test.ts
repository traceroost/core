import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader, copilotShutdownDelta } from '../logReader'

// Synthetic Copilot CLI event logs (no real user data). Before 1.0.107 the CLI writes no per-call
// usage: its only input and cache counts are the session.shutdown rollups, and a resumed session
// writes one per run, each holding the session's totals so far.

const SID = '5b1d0c00-0000-4000-8000-0000000000aa'

function writeEvents(home: string, events: Record<string, unknown>[]): string {
  const file = path.join(home, '.copilot', 'session-state', SID, 'events.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, events.map(e => JSON.stringify(e)).join('\n') + '\n')
  return file
}

let seq = 0
const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 9, min)).toISOString()
const ev = (type: string, min: number, data: Record<string, unknown>) => ({ type, id: `ev-${++seq}`, timestamp: at(min), data })
const start = (min: number) => ev('session.start', min, { selectedModel: 'claude-sonnet-4.5', context: { cwd: '/work/repo' }, startTime: at(min) })
const prompt = (min: number, text: string) => ev('user.message', min, { content: text, transformedContent: text })
const reply = (min: number, outputTokens?: number) => ev('assistant.message', min, outputTokens === undefined ? { content: 'ok' } : { content: 'ok', outputTokens })
/** usage is cache-inclusive input, as the CLI writes it. */
const shutdown = (min: number, metrics: Record<string, { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }>) =>
  ev('session.shutdown', min, { modelMetrics: Object.fromEntries(Object.entries(metrics).map(([m, usage]) => [m, { usage, requests: { count: 1 } }])) })
const record = (min: number, usage: Record<string, unknown>) => ev('session.usage_record', min, { usage: { model: 'claude-sonnet-4.5', ...usage } })

suite('LogReader: Copilot CLI shutdown rollups', () => {
  let home: string
  let prevHome: string | undefined
  setup(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-copilot-shutdown-'))
    prevHome = process.env.HOME
    process.env.HOME = home
  })
  teardown(() => {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    fs.rmSync(home, { recursive: true, force: true })
  })

  const parse = (file: string) => new LogReader().parseFile(file, 'copilot').map(r => r.card)
  const sum = (cards: ReturnType<typeof parse>, k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreateTokens') =>
    cards.reduce((n, c) => n + (c[k] ?? 0), 0)

  test('a resumed session counts each run once: later shutdowns add only what they add over the one before', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'first'), reply(2, 100),
      shutdown(3, { 'claude-sonnet-4.5': { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 600, cacheWriteTokens: 200 } }),
      // Resumed: the second shutdown holds both runs' totals.
      prompt(10, 'second'), reply(11, 50),
      shutdown(12, { 'claude-sonnet-4.5': { inputTokens: 1600, outputTokens: 150, cacheReadTokens: 1100, cacheWriteTokens: 250 } }),
    ])
    const cards = parse(file)
    assert.strictEqual(cards.length, 2)
    // Session totals equal the last rollup's, not the sum of both rollups.
    assert.strictEqual(sum(cards, 'cacheReadTokens'), 1100)
    assert.strictEqual(sum(cards, 'cacheCreateTokens'), 250)
    assert.strictEqual(sum(cards, 'inputTokens'), 1600, 'card input includes cache, like the rollup')
    assert.strictEqual(sum(cards, 'outputTokens'), 150, 'output comes from assistant.message, never twice')
    // Each run's increase lands on the turn it was written in.
    assert.deepStrictEqual(cards.map(c => [c.inputTokens, c.cacheReadTokens, c.cacheCreateTokens]), [[1000, 600, 200], [600, 500, 50]])
  })

  test('a total below the previous shutdown is a reset (compaction), so it is all new', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'first'), reply(2, 10),
      shutdown(3, { m: { inputTokens: 5000, outputTokens: 10, cacheReadTokens: 4000, cacheWriteTokens: 500 } }),
      prompt(10, 'second'), reply(11, 10),
      shutdown(12, { m: { inputTokens: 800, outputTokens: 10, cacheReadTokens: 300, cacheWriteTokens: 100 } }),
    ])
    const cards = parse(file)
    assert.deepStrictEqual(cards.map(c => c.cacheReadTokens), [4000, 300])
    assert.strictEqual(sum(cards, 'inputTokens'), 5800)
  })

  test('after a compaction the next shutdown\'s totals are all new, even when larger than the last', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'first'), reply(2, 10),
      shutdown(3, { m: { inputTokens: 40_000, outputTokens: 10, cacheReadTokens: 30_000, cacheWriteTokens: 1_000 } }),
      prompt(10, 'second'), reply(11, 10),
      ev('session.compaction_complete', 12, { success: true }),
      shutdown(13, { m: { inputTokens: 60_000, outputTokens: 10, cacheReadTokens: 50_000, cacheWriteTokens: 2_000 } }),
    ])
    const cards = parse(file)
    assert.deepStrictEqual(cards.map(c => c.inputTokens), [40_000, 60_000])
  })

  test('a failed compaction resets nothing', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'first'), reply(2, 10),
      shutdown(3, { m: { inputTokens: 40_000, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
      prompt(10, 'second'), reply(11, 10),
      ev('session.compaction_complete', 12, { success: false }),
      shutdown(13, { m: { inputTokens: 60_000, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
    ])
    assert.deepStrictEqual(parse(file).map(c => c.inputTokens), [40_000, 20_000])
  })

  test('models are differenced separately', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'a'), reply(2, 1),
      shutdown(3, { a: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
      prompt(10, 'b'), reply(11, 1),
      shutdown(12, { a: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, b: { inputTokens: 40, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
    ])
    assert.deepStrictEqual(parse(file).map(c => c.inputTokens), [100, 40])
  })

  test('a run whose messages carry no outputTokens takes its output from the rollup', () => {
    const file = writeEvents(home, [
      start(0), prompt(1, 'a'), reply(2),
      shutdown(3, { m: { inputTokens: 100, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
    ])
    const [card] = parse(file)
    assert.strictEqual(card.outputTokens, 30)
    assert.strictEqual(card.sourceRank, 2, 'a turn the rollup covers is complete')
  })

  test('shutdowns before the first usage record count; the ones after repeat the records and do not', () => {
    const file = writeEvents(home, [
      // An older session ...
      start(0), prompt(1, 'old'), reply(2, 20),
      shutdown(3, { 'claude-sonnet-4.5': { inputTokens: 1000, outputTokens: 20, cacheReadTokens: 800, cacheWriteTokens: 100 } }),
      // ... resumed in a CLI that writes a usage record per call.
      prompt(10, 'new'),
      record(11, { inputTokens: 500, outputTokens: 40, cacheReadTokens: 400, cacheWriteTokens: 50 }),
      reply(11),
      shutdown(12, { 'claude-sonnet-4.5': { inputTokens: 1500, outputTokens: 60, cacheReadTokens: 1200, cacheWriteTokens: 150 } }),
    ])
    const cards = parse(file)
    assert.deepStrictEqual(cards.map(c => [c.inputTokens, c.outputTokens, c.cacheReadTokens]), [[1000, 20, 800], [500, 40, 400]])
  })

  test('a shutdown written before any prompt goes to the first turn', () => {
    const file = writeEvents(home, [
      start(0),
      shutdown(1, { m: { inputTokens: 300, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0 } }),
      prompt(5, 'hi'), reply(6, 5),
      shutdown(7, { m: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 200, cacheWriteTokens: 0 } }),
    ])
    const cards = parse(file)
    assert.strictEqual(cards.length, 1)
    assert.strictEqual(cards[0].inputTokens, 500)
    assert.strictEqual(cards[0].cacheReadTokens, 200)
  })

  test('copilotShutdownDelta: difference, reset and first rollup', () => {
    assert.deepStrictEqual(copilotShutdownDelta({ inputTokens: 10, cacheReadTokens: 4 }, undefined), { inputTokens: 10, cacheReadTokens: 4 })
    assert.deepStrictEqual(copilotShutdownDelta({ inputTokens: 15, cacheReadTokens: 6 }, { inputTokens: 10, cacheReadTokens: 4 }), { inputTokens: 5, cacheReadTokens: 2 })
    assert.deepStrictEqual(copilotShutdownDelta({ inputTokens: 3, cacheReadTokens: 1 }, { inputTokens: 10, cacheReadTokens: 4 }), { inputTokens: 3, cacheReadTokens: 1 })
    // A field that went down while input went up is clamped, never negative.
    assert.deepStrictEqual(copilotShutdownDelta({ inputTokens: 12, cacheReadTokens: 2 }, { inputTokens: 10, cacheReadTokens: 4 }), { inputTokens: 2, cacheReadTokens: 0 })
  })
})
