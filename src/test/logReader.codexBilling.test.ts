import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader } from '../logReader'
import { calcSessionCostUsd, calcTokenCostUsd, isPricedCallEntry, setCloudRateOverrides } from '../pricing'
import { codexCalls, codexCompactionCalls, codexCopiedCalls, codexFastLines, codexFork, codexOwnStart } from '../codexUsage'

// Synthetic Codex rollouts in the on-disk shape (no real user data).
const PARENT = '019b0000-0000-7000-8000-000000000001'
const CHILD = '019b0000-0000-7000-8000-00000000000a'
const T0 = '2026-11-01T09:00:00.000Z'
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString()

type Line = Record<string, unknown>
const meta = (id: string, extra: Record<string, unknown> = {}): Line => ({ timestamp: at(0), type: 'session_meta', payload: { id, cwd: '/work/repo', ...extra } })
const settings = (ms: number, thread?: string, tier?: string): Line => ({
  timestamp: at(ms), type: 'event_msg',
  payload: { type: 'thread_settings_applied', ...(thread ? { thread_id: thread } : {}), thread_settings: tier === undefined ? {} : { service_tier: tier } },
})
const context = (ms: number, turnId: string, model = 'gpt-5.5'): Line => ({ timestamp: at(ms), type: 'turn_context', payload: { model, turn_id: turnId } })
const prompt = (ms: number, text: string): Line => ({ timestamp: at(ms), type: 'event_msg', payload: { type: 'user_message', message: text } })
const usage = (input: number, cached: number, output: number) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0 })
const tokenCount = (ms: number, total: ReturnType<typeof usage>, last: ReturnType<typeof usage>): Line =>
  ({ timestamp: at(ms), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } })
const record = (ms: number, thread: string, responseId: string, u: ReturnType<typeof usage>): Line =>
  ({ timestamp: at(ms), type: 'token_usage_record', payload: { thread_id: thread, response_id: responseId, usage: u } })

function writeRollout(dir: string, id: string, lines: Line[]): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `rollout-2026-11-01T09-00-00-${id}.jsonl`)
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  // Old enough that a turn without an id yet isn't held back for the next read.
  const old = new Date(Date.parse(T0) + 3_600_000)
  fs.utimesSync(file, old, old)
  return file
}

const readCodex = (file: string) => new LogReader().parseFile(file, 'codex')

suite('Codex usage — forks and spawned subagents', () => {
  let tmp: string
  let savedHome: string | undefined
  let dayDir: string
  setup(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-codex-billing-'))
    dayDir = path.join(tmp, 'codex', 'sessions', '2026', '11', '01')
    savedHome = process.env['CODEX_HOME']
    process.env['CODEX_HOME'] = path.join(tmp, 'codex')
  })
  teardown(() => {
    if (savedHome === undefined) delete process.env['CODEX_HOME']
    else process.env['CODEX_HOME'] = savedHome
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  // Codex 0.152+: the copy keeps the parent's thread id on its settings line, the child's own usage
  // records carry the child's id, and the first token_count totals carry the parent's whole usage.
  const spawnedChild = (): Line[] => [
    meta(CHILD, { forked_from_id: PARENT, source: { subagent: { thread_spawn: { parent_thread_id: PARENT, depth: 1 } } } }),
    settings(1, PARENT),
    context(2, 'child-turn'),
    prompt(3, 'do the subtask'),
    tokenCount(4, usage(990_000, 0, 10_000), usage(990_000, 0, 10_000)),
    record(5, CHILD, 'resp_child_1', usage(10_000, 2_000, 100)),
    tokenCount(6, usage(1_000_000, 2_000, 10_100), usage(10_000, 2_000, 100)),
    record(7, CHILD, 'resp_child_2', usage(10_000, 2_000, 100)),
    tokenCount(8, usage(1_010_000, 4_000, 10_200), usage(10_000, 2_000, 100)),
  ]

  test('a spawned subagent bills only its own calls, not the parent usage its totals carry', () => {
    const file = writeRollout(dayDir, CHILD, spawnedChild())
    const [result] = readCodex(file)
    assert.strictEqual(result.card.inputTokens, 20_000)
    assert.strictEqual(result.card.cacheReadTokens, 4_000)
    assert.strictEqual(result.card.outputTokens, 200)
    const calls = (result.card.timeline ?? []).filter(isPricedCallEntry)
    assert.strictEqual(calls.length, 2)
    const oneCall = calcTokenCostUsd(10_000 - 2_000, 2_000, 0, 100, 'gpt-5.5')
    assert.ok(Math.abs(calcSessionCostUsd(result.card) - 2 * oneCall) < 1e-12)
  })

  test('a fork without thread markers: the calls that repeat the parent rollout are the parent\'s', () => {
    writeRollout(dayDir, PARENT, [
      meta(PARENT), context(1, 'parent-turn'), prompt(2, 'start'),
      tokenCount(3, usage(5_000, 0, 50), usage(5_000, 0, 50)),
      tokenCount(4, usage(11_000, 4_000, 120), usage(6_000, 4_000, 70)),
    ])
    const child = writeRollout(dayDir, CHILD, [
      meta(CHILD, { forked_from_id: PARENT }),
      // The copied history, turn id and all.
      context(1, 'parent-turn'), prompt(2, 'start'),
      tokenCount(3, usage(5_000, 0, 50), usage(5_000, 0, 50)),
      tokenCount(4, usage(11_000, 4_000, 120), usage(6_000, 4_000, 70)),
      // The fork's own turn.
      context(10, 'fork-turn'), prompt(11, 'try it another way'),
      tokenCount(12, usage(18_000, 9_000, 200), usage(7_000, 5_000, 80)),
    ])
    const results = readCodex(child)
    assert.deepStrictEqual(results.map(r => r.card.userRequest), ['try it another way'])
    assert.strictEqual(results[0].card.inputTokens, 7_000)
    assert.strictEqual(results[0].card.cacheReadTokens, 5_000)
    assert.strictEqual(results[0].card.outputTokens, 80)
  })

  test('a fork whose parent rollout is gone keeps its totals as they are', () => {
    const child = writeRollout(dayDir, CHILD, [
      meta(CHILD, { forked_from_id: PARENT }),
      context(1, 'fork-turn'), prompt(2, 'go'),
      tokenCount(3, usage(5_000, 0, 50), usage(5_000, 0, 50)),
    ])
    assert.strictEqual(readCodex(child)[0].card.inputTokens, 5_000)
  })
})

suite('Codex usage — Fast mode', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-codex-fast-')) })
  teardown(() => { setCloudRateOverrides({}); fs.rmSync(tmp, { recursive: true, force: true }) })

  const rollout = (): Line[] => [
    meta(CHILD), settings(1, CHILD, 'priority'), context(2, 'turn-1'), prompt(3, 'fast please'),
    tokenCount(4, usage(10_000, 0, 100), usage(10_000, 0, 100)),
    settings(5, CHILD, 'default'),
    tokenCount(6, usage(20_000, 0, 200), usage(10_000, 0, 100)),
  ]

  test('calls made with the priority (Fast) tier are billed at the model\'s Fast mode rate', () => {
    setCloudRateOverrides({ 'gpt-5.5-fast': { inputPerMTok: 12.5, cacheReadPerMTok: 1.25, cacheWritePerMTok: 0, outputPerMTok: 75 } })
    const [result] = readCodex(writeRollout(tmp, CHILD, rollout()))
    const calls = (result.card.timeline ?? []).filter(isPricedCallEntry)
    assert.deepStrictEqual(calls.map(c => c.model), ['gpt-5.5-fast', 'gpt-5.5'])
    const expected = calcTokenCostUsd(10_000, 0, 0, 100, 'gpt-5.5-fast') + calcTokenCostUsd(10_000, 0, 0, 100, 'gpt-5.5')
    assert.ok(Math.abs(calcSessionCostUsd(result.card) - expected) < 1e-12)
  })

  test('a model with no Fast mode rate keeps its standard rate', () => {
    const [result] = readCodex(writeRollout(tmp, CHILD, rollout().map(l => l.type === 'turn_context' ? context(2, 'turn-1', 'gpt-no-fast-row') : l)))
    assert.deepStrictEqual((result.card.timeline ?? []).filter(isPricedCallEntry).map(c => c.model), ['gpt-no-fast-row', 'gpt-no-fast-row'])
  })

  test('the tier holds until a settings line names another; one without service_tier changes nothing', () => {
    const lines = [settings(0, CHILD, 'fast'), settings(1, CHILD), prompt(2, 'x'), settings(3, CHILD, 'flex'), settings(4, CHILD, 'priority')]
    assert.deepStrictEqual(codexFastLines(lines), [true, true, true, false, true])
  })
})

suite('Codex usage — compaction and per-call usage', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-codex-compact-')) })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  test('a remote compaction\'s usage, which no token_count total includes, is billed', () => {
    const file = writeRollout(tmp, CHILD, [
      meta(CHILD), context(1, 'turn-1'), prompt(2, 'long task'),
      tokenCount(3, usage(10_000, 0, 100), usage(10_000, 0, 100)),
      record(4, CHILD, 'resp_compact', usage(50_000, 20_000, 2_000)),
      { timestamp: at(5), type: 'compacted', payload: { message: '', compaction_response_id: 'resp_compact' } },
      tokenCount(6, usage(15_000, 0, 150), usage(5_000, 0, 50)),
    ])
    const [result] = readCodex(file)
    assert.strictEqual(result.card.inputTokens, 15_000 + 50_000)
    assert.strictEqual(result.card.cacheReadTokens, 20_000)
    assert.strictEqual(result.card.outputTokens, 150 + 2_000)
    assert.deepStrictEqual((result.card.timeline ?? []).filter(isPricedCallEntry).map(c => c.label), ['Call 1', 'Compaction', 'Call 2'])
  })

  test('a local compaction, counted by an advancing token_count, is not billed twice', () => {
    const parsed = [
      record(1, CHILD, 'resp_compact', usage(50_000, 0, 2_000)),
      tokenCount(2, usage(50_000, 0, 2_000), usage(50_000, 0, 2_000)),
      { timestamp: at(3), type: 'compacted', payload: { compaction_response_id: 'resp_compact' } },
    ]
    assert.deepStrictEqual(codexCompactionCalls(parsed), [])
  })

  test('a call is its last_token_usage; a repeated total adds nothing; a total alone gives its advance', () => {
    const parsed = [
      tokenCount(1, usage(100, 0, 10), usage(100, 0, 10)),
      tokenCount(2, usage(100, 0, 10), usage(100, 0, 10)),
      { timestamp: at(3), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(250, 50, 30) } } },
    ]
    assert.deepStrictEqual(codexCalls(parsed).map(c => [c.index, c.usage.input_tokens, c.usage.cached_input_tokens, c.usage.output_tokens]), [[0, 100, 0, 10], [2, 150, 50, 20]])
  })
})

suite('Codex usage — where a fork\'s own usage starts', () => {
  test('codexFork reads a fork and a spawned subagent; a plain rollout is neither', () => {
    assert.deepStrictEqual(codexFork([meta(CHILD, { forked_from_id: PARENT })]), { childId: CHILD, parentId: PARENT, spawned: false })
    assert.deepStrictEqual(codexFork([meta(CHILD, { source: { subagent: { thread_spawn: { parent_thread_id: PARENT } } } })]), { childId: CHILD, parentId: PARENT, spawned: true })
    assert.strictEqual(codexFork([meta(CHILD)]), null)
  })

  test('the thread markers decide, without reading the parent', () => {
    const parsed = [meta(CHILD, { forked_from_id: PARENT }), settings(1, PARENT), tokenCount(2, usage(9, 0, 1), usage(9, 0, 1)), settings(3, CHILD)]
    let read = false
    assert.strictEqual(codexOwnStart(parsed, codexFork(parsed), () => { read = true; return [] }), 3)
    assert.strictEqual(read, false)
  })

  test('copied calls match the start of the parent, or a stretch ending where the parent ends', () => {
    const u = (n: number) => usage(n, 0, 1)
    assert.strictEqual(codexCopiedCalls([u(1), u(2), u(3)], [u(1), u(2), u(9)]), 2)
    assert.strictEqual(codexCopiedCalls([u(1), u(2), u(3)], [u(2), u(3), u(9)]), 2)
    assert.strictEqual(codexCopiedCalls([u(1), u(2)], [u(7), u(8)]), 0)
  })
})
