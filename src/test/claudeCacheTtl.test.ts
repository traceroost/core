import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { applyClaudeCacheTtl, claudeOneHourCacheWrites, clearClaudeCacheTtl, TTL_GIVE_UP_MS, TTL_RESCAN_MS } from '../claudeCacheTtl'
import { ClaudeTurnJoiner, setClaudeTurnJoiner } from '../claudeTurnJoin'
import { summarizeSpans } from '../spanSummarizer'
import { LogReader } from '../logReader'
import { calcSessionCostUsd, calcEntryCostUsd, calcTokenCostUsd, lookupRates, oneHourCacheWriteRate } from '../pricing'
import type { SessionSummaryCard, TimelineEntry } from '../summarizers/summarizerTypes'
import type { Span } from '../types'

// Claude cache writes come in two TTLs: 5-minute at 1.25x input, 1-hour at 2x. Every record below
// is synthetic, in the shape Claude Code writes it.

const SID = '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d'
const close = (a: number, b: number) => Math.abs(a - b) < 1e-12
const usage = (cc: number, oneHour: number, extra: Record<string, number> = {}) => ({
  input_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: cc, output_tokens: 10,
  cache_creation: { ephemeral_1h_input_tokens: oneHour, ephemeral_5m_input_tokens: cc - oneHour }, ...extra,
})
const assistant = (uuid: string, requestId: string, ts: string, u: Record<string, unknown>) =>
  ({ type: 'assistant', uuid, sessionId: SID, requestId, timestamp: ts, cwd: '/work/repo', message: { id: `msg_${requestId}`, model: 'claude-sonnet-5', usage: u, content: [{ type: 'text', text: 'ok' }] } })
const writeJsonl = (file: string, lines: Record<string, unknown>[]) => fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
const appendJsonl = (file: string, lines: Record<string, unknown>[]) => fs.appendFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')

suite('Claude 1-hour cache writes — pricing', () => {
  const rates = lookupRates('claude-sonnet-5')!

  test('a 1-hour write costs 2x input, a 5-minute one the model\'s cache-write rate', () => {
    assert.strictEqual(oneHourCacheWriteRate(rates), 4)
    const entry = { type: 'llm', model: 'claude-sonnet-5', inputTokens: 1_000, cacheCreateTokens: 1_000, cacheCreate1hTokens: 600 }
    assert.ok(close(calcEntryCostUsd(entry, 'claude-sonnet-5'), (400 * 2.5 + 600 * 4) / 1e6))
  })

  test('the 1-hour subset never exceeds the call\'s writes', () => {
    const over = { type: 'llm', model: 'claude-sonnet-5', inputTokens: 1_000, cacheCreateTokens: 1_000, cacheCreate1hTokens: 5_000 }
    assert.ok(close(calcEntryCostUsd(over, 'claude-sonnet-5'), (1_000 * 4) / 1e6))
  })

  test('without a split every write is priced at the 5-minute rate, as before', () => {
    const entry = { type: 'llm', model: 'claude-sonnet-5', inputTokens: 1_000, cacheCreateTokens: 1_000 }
    assert.ok(close(calcEntryCostUsd(entry, 'claude-sonnet-5'), calcTokenCostUsd(0, 0, 1_000, 0, 'claude-sonnet-5')))
  })

  test('in the long-context tier a 1-hour write is 2x that tier\'s input rate', () => {
    // claude-haiku-5-5 bills a call over 100K at $0.50 input and $0.625 5-minute writes.
    const entry = { type: 'llm', model: 'claude-haiku-5-5', inputTokens: 150_000, cacheCreateTokens: 150_000, cacheCreate1hTokens: 150_000 }
    assert.ok(close(calcEntryCostUsd(entry, 'claude-haiku-5-5'), (150_000 * 1.0) / 1e6))
  })

  test('a session\'s 1-hour writes that no call accounts for are priced at the flat 1-hour rate', () => {
    const session = { model: 'claude-sonnet-5', inputTokens: 1_000, cacheReadTokens: 0, cacheCreateTokens: 1_000, cacheCreate1hTokens: 1_000, outputTokens: 0, timeline: [] }
    assert.ok(close(calcSessionCostUsd(session), (1_000 * 4) / 1e6))
    const withCall = { ...session, timeline: [{ type: 'llm', inputTokens: 1_000, cacheCreateTokens: 1_000, cacheCreate1hTokens: 1_000 }] }
    assert.ok(close(calcSessionCostUsd(withCall), (1_000 * 4) / 1e6), 'priced once, on the call')
  })
})

suite('Claude 1-hour cache writes — transcripts', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-ttl-')); clearClaudeCacheTtl() })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }); setClaudeTurnJoiner(null) })

  test('claudeOneHourCacheWrites: the breakdown, clamped to the flat counter; absent or malformed reads 0', () => {
    assert.strictEqual(claudeOneHourCacheWrites(usage(1_000, 700), 1_000), 700)
    assert.strictEqual(claudeOneHourCacheWrites(usage(1_000, 7_000), 1_000), 1_000)
    assert.strictEqual(claudeOneHourCacheWrites({ cache_creation_input_tokens: 10 }, 10), 0)
    assert.strictEqual(claudeOneHourCacheWrites({ cache_creation: [5] }, 10), 0)
    assert.strictEqual(claudeOneHourCacheWrites({ cache_creation: { ephemeral_1h_input_tokens: '5' } }, 10), 0)
    assert.strictEqual(claudeOneHourCacheWrites(undefined, 10), 0)
  })

  test('the log path keeps each response\'s split, on its call and on the card', () => {
    const file = path.join(tmp, `${SID}.jsonl`)
    writeJsonl(file, [
      { type: 'user', uuid: 'u1', sessionId: SID, promptId: 'p-1', timestamp: '2026-11-01T10:00:00.000Z', cwd: '/work/repo', message: { role: 'user', content: 'go' } },
      assistant('a1', 'req-1', '2026-11-01T10:00:01.000Z', usage(10_000, 10_000)),
      assistant('a2', 'req-2', '2026-11-01T10:00:02.000Z', usage(3_000, 1_000)),
    ])
    const card = new LogReader().parseFile(file, 'claude')[0].card
    assert.strictEqual(card.cacheCreateTokens, 13_000)
    assert.strictEqual(card.cacheCreate1hTokens, 11_000)
    assert.deepStrictEqual(card.timeline.filter(e => e.type !== 'user_input').map(e => e.cacheCreate1hTokens), [10_000, 1_000])
    const expected = calcTokenCostUsd(2, 0, 10_000, 10, 'claude-sonnet-5') + 10_000 * (4 - 2.5) / 1e6
                   + calcTokenCostUsd(2, 0, 3_000, 10, 'claude-sonnet-5') + 1_000 * (4 - 2.5) / 1e6
    assert.ok(close(calcSessionCostUsd(card), expected))
  })

  test('the captured Claude Code 2.1.332 turn costs what Claude Code itself recorded for that model', () => {
    // The capture's cost-state record (Claude Code's own running total) splits its cost per model;
    // the title-generation call it also counts is never written to the transcript, so only the
    // models the transcript's responses name are compared.
    const dir = path.join(__dirname, '../../../src/test/fixtures/agents/claude/2.1.332/files/.claude/projects/-repo')
    const file = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.jsonl'))!)
    const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
    const costState = rows.filter(r => r['type'] === 'cost-state').pop() as { modelUsage: Record<string, { costUSD: number }> }
    const models = new Set(rows.filter(r => r['type'] === 'assistant').map(r => (r['message'] as { model: string }).model))
    const theirs = [...models].reduce((sum, m) => sum + (costState.modelUsage[m]?.costUSD ?? 0), 0)
    const ours = new LogReader().parseFile(file, 'claude').reduce((sum, r) => sum + calcSessionCostUsd(r.card), 0)
    assert.ok(theirs > 0)
    assert.ok(Math.abs(ours - theirs) < 1e-6, `ours ${ours} vs Claude Code's ${theirs}`)
  })
})

suite('Claude 1-hour cache writes — OTEL, by request id', () => {
  let tmp: string
  let main: string
  setup(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-ttl-otel-'))
    main = path.join(tmp, `${SID}.jsonl`)
    clearClaudeCacheTtl()
  })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }); setClaudeTurnJoiner(null) })

  const call = (requestId: string | undefined, cacheCreate: number): TimelineEntry => ({
    type: 'llm', spanId: `s-${requestId}`, label: 'LLM', durationMs: 0, isError: false, timestamp: '',
    inputTokens: cacheCreate + 2, cacheCreateTokens: cacheCreate, ...(requestId ? { requestId } : {}),
  })
  const card = (timeline: TimelineEntry[]): SessionSummaryCard => ({
    sessionId: 'x', traceId: 'x', source: 'claude_code', dataSource: 'otel', workspace: '', userRequest: '', model: 'claude-sonnet-5',
    turns: timeline.length, inputTokens: timeline.reduce((s, e) => s + (e.inputTokens ?? 0), 0), outputTokens: 0, cacheReadTokens: 0,
    cacheCreateTokens: timeline.reduce((s, e) => s + (e.cacheCreateTokens ?? 0), 0), cacheHitRate: 0, durationMs: 0, startTime: '',
    filesRead: [], filesSearched: [], filesChanged: [], filesWritten: [], toolCounts: {}, totalToolCalls: 0, totalLlmCalls: timeline.length,
    errors: 0, outcome: 'text_response', timeline, backgroundSpans: [], loopSignals: [],
  })

  test('each call takes its own split from the main transcript or a subagent transcript', () => {
    writeJsonl(main, [assistant('a1', 'req-main', '2026-11-01T10:00:01.000Z', usage(5_000, 5_000))])
    const subDir = path.join(tmp, SID, 'subagents')
    fs.mkdirSync(subDir, { recursive: true })
    writeJsonl(path.join(subDir, 'agent-abc.jsonl'), [assistant('s1', 'req-sub', '2026-11-01T10:00:02.000Z', usage(2_000, 0))])
    const c = card([call('req-main', 5_000), call('req-sub', 2_000), call(undefined, 300)])
    applyClaudeCacheTtl(c, SID, () => [main], 0)
    assert.deepStrictEqual(c.timeline.map(e => e.cacheCreate1hTokens), [5_000, undefined, undefined])
    assert.strictEqual(c.cacheCreate1hTokens, 5_000)
  })

  test('a call not on disk yet stays 5-minute, is found after the transcript grows, and is never read twice', () => {
    writeJsonl(main, [assistant('a1', 'req-1', '2026-11-01T10:00:01.000Z', usage(1_000, 1_000))])
    let scans = 0
    const find = () => { scans++; return [main] }
    const c = card([call('req-1', 1_000), call('req-2', 4_000)])
    applyClaudeCacheTtl(c, SID, find, 0)
    assert.deepStrictEqual(c.timeline.map(e => e.cacheCreate1hTokens), [1_000, undefined])
    appendJsonl(main, [assistant('a2', 'req-2', '2026-11-01T10:00:05.000Z', usage(4_000, 3_000))])
    applyClaudeCacheTtl(c, SID, find, 1_000)
    assert.strictEqual(scans, 1, 'within TTL_RESCAN_MS of the last scan the files are not listed again')
    applyClaudeCacheTtl(c, SID, find, TTL_RESCAN_MS)
    assert.strictEqual(scans, 2)
    assert.deepStrictEqual(c.timeline.map(e => e.cacheCreate1hTokens), [1_000, 3_000])
    assert.strictEqual(c.cacheCreate1hTokens, 4_000)
    applyClaudeCacheTtl(c, SID, find, 10 * TTL_RESCAN_MS)
    assert.strictEqual(scans, 2, 'every call found: nothing is looked up')
  })

  test('a call still missing long after it was made is not looked for again (deleted transcript, unlogged call)', () => {
    writeJsonl(main, [assistant('a1', 'req-1', '2026-11-01T10:00:01.000Z', usage(1_000, 1_000))])
    let scans = 0
    const find = () => { scans++; return [main] }
    const made = Date.parse('2026-11-01T10:00:00.000Z')
    const recent = { ...call('req-recent', 500), timestamp: new Date(made).toISOString() }
    const c = card([call('req-1', 1_000), recent])
    // Within the give-up window a missing call is looked for again (throttled).
    applyClaudeCacheTtl(c, SID, find, made + 1_000)
    applyClaudeCacheTtl(c, SID, find, made + 1_000 + TTL_RESCAN_MS)
    assert.strictEqual(scans, 2)
    // Past it, one more scan, then never again; it keeps the 5-minute rate it already had.
    applyClaudeCacheTtl(c, SID, find, made + TTL_GIVE_UP_MS + 1)
    applyClaudeCacheTtl(c, SID, find, made + TTL_GIVE_UP_MS + 10 * TTL_RESCAN_MS)
    assert.strictEqual(scans, 3)
    assert.deepStrictEqual(c.timeline.map(e => e.cacheCreate1hTokens), [1_000, undefined])
  })

  test('an old call missed by the first scan after a restart is looked for again, and found', () => {
    const made = Date.parse('2026-11-01T10:00:00.000Z')
    const old = { ...call('req-late', 900), timestamp: new Date(made).toISOString() }
    const c = card([old])
    // The transcript isn't reachable yet (a projects root not mounted).
    applyClaudeCacheTtl(c, SID, () => [], made + 30 * 60_000)
    writeJsonl(main, [assistant('a1', 'req-late', '2026-11-01T10:00:00.500Z', usage(900, 900))])
    applyClaudeCacheTtl(c, SID, () => [main], made + 30 * 60_000 + TTL_RESCAN_MS)
    assert.strictEqual(c.timeline[0].cacheCreate1hTokens, 900)
  })

  test('a partly written last line is read once it is complete', () => {
    const line = JSON.stringify(assistant('a1', 'req-1', '2026-11-01T10:00:01.000Z', usage(1_000, 800)))
    fs.writeFileSync(main, line.slice(0, 40))
    const c = card([call('req-1', 1_000)])
    applyClaudeCacheTtl(c, SID, () => [main], 0)
    assert.strictEqual(c.timeline[0].cacheCreate1hTokens, undefined)
    fs.appendFileSync(main, line.slice(40) + '\n')
    applyClaudeCacheTtl(c, SID, () => [main], TTL_RESCAN_MS)
    assert.strictEqual(c.timeline[0].cacheCreate1hTokens, 800)
  })

  test('summarizeSpans: a Claude OTEL card gets its calls\' split through the joiner\'s transcripts', () => {
    writeJsonl(main, [
      { type: 'user', uuid: 'u1', sessionId: SID, promptId: 'p-1', timestamp: '2026-11-01T10:00:00.017Z', cwd: '/work/repo', message: { role: 'user', content: 'go' } },
      assistant('a1', 'req-otel', '2026-11-01T10:00:02.000Z', usage(9_000, 8_000)),
    ])
    setClaudeTurnJoiner(new ClaudeTurnJoiner({ findTranscripts: sid => (sid === SID ? [main] : []), holdMs: 0 }))
    const start = Date.parse('2026-11-01T10:00:00.000Z')
    const ns = (ms: number) => `${BigInt(ms) * 1_000_000n}`
    const attr = (key: string, v: string | number) => typeof v === 'number' ? { key, value: { intValue: v } } : { key, value: { stringValue: v } }
    const spans: Span[] = [
      { traceId: 't1', spanId: 'i1', name: 'claude_code.interaction', startTime: ns(start), endTime: ns(start + 4000), attributes: [attr('session.id', SID)] },
      { traceId: 't1', spanId: 'l1', parentSpanId: 'i1', name: 'claude_code.llm_request', startTime: ns(start + 500), endTime: ns(start + 3000),
        attributes: [attr('session.id', SID), attr('model', 'claude-sonnet-5'), attr('request_id', 'req-otel'),
          attr('input_tokens', 2), attr('output_tokens', 10), attr('cache_read_tokens', 0), attr('cache_creation_tokens', 9_000)] },
    ]
    const otel = summarizeSpans(spans).sessions.find(s => s.source === 'claude_code')!
    assert.strictEqual(otel.cacheCreate1hTokens, 8_000)
    const llm = otel.timeline.find(e => e.type === 'llm')!
    assert.strictEqual(llm.cacheCreate1hTokens, 8_000)
    assert.ok(close(calcSessionCostUsd(otel), calcTokenCostUsd(2, 0, 9_000, 10, 'claude-sonnet-5') + 8_000 * (4 - 2.5) / 1e6))
  })
})
