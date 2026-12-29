import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { parseGeminiSession, geminiSessionFromJsonl } from '../agentLogs/geminiCli'
import { parseClineTask, parseClineSession } from '../agentLogs/cline'
import { LogReader } from '../logReader'
import { calcSessionCostUsd, calcTokenCostUsd, isPricedCallEntry } from '../pricing'

// Synthetic session files in each agent's on-disk shape (no real user data).

suite('agentLogs billing: Gemini CLI', () => {
  const session = (messages: unknown[]) => ({ sessionId: 's-1', projectHash: '', startTime: '2026-12-20T10:00:00.000Z', messages })
  const reply = (id: string, model: string, tokens: Record<string, number>) =>
    ({ id, type: 'gemini', timestamp: '2026-12-20T10:00:05.000Z', content: 'done', model, tokens })

  test('tool-use prompt tokens are billed as input, and each reply is priced at its own model', () => {
    const s = parseGeminiSession(session([
      { id: 'u1', type: 'user', timestamp: '2026-12-20T10:00:00.000Z', content: 'fix it' },
      reply('g1', 'gemini-2.5-pro', { input: 10_000, output: 100, cached: 4_000, thoughts: 50, tool: 2_000, total: 12_150 }),
      reply('g2', 'gemini-2.5-flash', { input: 20_000, output: 200, cached: 0, thoughts: 0, tool: 0, total: 20_200 }),
    ]), 'x')!
    const [t] = s.turns
    assert.strictEqual(t.input, (10_000 - 4_000) + 2_000 + 20_000)
    const calls = t.timeline.filter(isPricedCallEntry)
    assert.deepStrictEqual(calls.map(c => [c.model, c.inputTokens, c.cacheReadTokens, c.outputTokens]),
      [['gemini-2.5-pro', 12_000, 4_000, 150], ['gemini-2.5-flash', 20_000, undefined, 200]])
  })

  test('a JSONL session: metadata first, a message written again replaces itself, rewound replies stay billed', () => {
    const lines = [
      { sessionId: 's-2', projectHash: 'abc', startTime: '2026-12-20T10:00:00.000Z', lastUpdated: '2026-12-20T10:00:00.000Z', kind: 'main' },
      { id: 'u1', type: 'user', timestamp: '2026-12-20T10:00:01.000Z', content: [{ text: 'first' }] },
      { id: 'g1', type: 'gemini', timestamp: '2026-12-20T10:00:02.000Z', content: '', model: 'gemini-2.5-pro' },
      { id: 'g1', type: 'gemini', timestamp: '2026-12-20T10:00:02.000Z', content: 'ok', model: 'gemini-2.5-pro', tokens: { input: 1_000, output: 10, cached: 0, thoughts: 0, tool: 0, total: 1_010 } },
      { $set: { lastUpdated: '2026-12-20T10:00:03.000Z' } },
      { $rewindTo: 'u1' },
      { id: 'u2', type: 'user', timestamp: '2026-12-20T10:01:00.000Z', content: [{ text: 'again' }] },
      { id: 'g2', type: 'gemini', timestamp: '2026-12-20T10:01:02.000Z', content: 'ok', model: 'gemini-2.5-pro', tokens: { input: 2_000, output: 20, cached: 0, thoughts: 0, tool: 0, total: 2_020 } },
    ].map(l => JSON.stringify(l)).join('\n')
    const doc = geminiSessionFromJsonl(lines)!
    assert.strictEqual(doc['sessionId'], 's-2')
    assert.strictEqual(doc['lastUpdated'], '2026-12-20T10:00:03.000Z')
    assert.deepStrictEqual((doc['messages'] as Array<{ id: string }>).map(m => m.id), ['u1', 'g1', 'u2', 'g2'])
    const s = parseGeminiSession(doc, 'x')!
    assert.deepStrictEqual(s.turns.map(t => [t.userRequest, t.input, t.output]), [['first', 1_000, 10], ['again', 2_000, 20]])
  })

  test('the reader picks up a .jsonl session and leaves out the .json it was continued from', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-gemini-jsonl-'))
    const saved = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] }
    try {
      const chats = path.join(home, '.gemini', 'tmp', 'a'.repeat(64), 'chats')
      fs.mkdirSync(path.join(chats, 'parent-id'), { recursive: true })
      const user = { id: 'u1', type: 'user', timestamp: '2026-12-20T10:00:01.000Z', content: 'go' }
      const g = { id: 'g1', type: 'gemini', timestamp: '2026-12-20T10:00:02.000Z', content: 'ok', model: 'gemini-2.5-pro', tokens: { input: 1_000, output: 10, cached: 0, thoughts: 0, tool: 0, total: 1_010 } }
      fs.writeFileSync(path.join(chats, 'session-2026-12-20T10-00-aaaa.json'), JSON.stringify({ sessionId: 's-3', projectHash: 'a'.repeat(64), messages: [user, g] }))
      fs.writeFileSync(path.join(chats, 'session-2026-12-20T10-00-aaaa.jsonl'), [{ sessionId: 's-3', projectHash: 'a'.repeat(64) }, user, g].map(l => JSON.stringify(l)).join('\n'))
      fs.writeFileSync(path.join(chats, 'parent-id', 'sub-1.jsonl'), [{ sessionId: 'sub-1', projectHash: 'a'.repeat(64), kind: 'subagent' }, { ...user, id: 'su1' }, { ...g, id: 'sg1' }].map(l => JSON.stringify(l)).join('\n'))
      process.env['HOME'] = home
      process.env['USERPROFILE'] = home
      const files = new LogReader().collectFileMeta().filter(e => e.agentKey === 'gemini').map(e => path.relative(chats, e.filePath)).sort()
      assert.deepStrictEqual(files, [path.join('parent-id', 'sub-1.jsonl'), 'session-2026-12-20T10-00-aaaa.jsonl'])
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

suite('agentLogs billing: Cline', () => {
  const req = (ts: number, modelId: string | undefined, tokens: Record<string, number>) =>
    ({ ts, type: 'say', say: 'api_req_started', ...(modelId !== undefined ? { modelInfo: { modelId, providerId: 'anthropic', mode: 'act' } } : {}), text: JSON.stringify(tokens) })

  test('each request is priced at the model it names; "unknown" falls back to task_metadata', () => {
    const task = parseClineTask([
      { ts: 1_000, type: 'say', say: 'task', text: 'do it' },
      req(2_000, 'claude-sonnet-4-5', { tokensIn: 100, tokensOut: 10, cacheReads: 1_000, cacheWrites: 500 }),
      req(3_000, 'unknown', { tokensIn: 200, tokensOut: 20, cacheReads: 0, cacheWrites: 0 }),
    ], 'task-1', [{ ts: 0, model: 'claude-haiku-4-5' }])!
    const calls = task.turns[0].timeline.filter(isPricedCallEntry)
    assert.deepStrictEqual(calls.map(c => [c.model, c.inputTokens, c.cacheReadTokens, c.cacheCreateTokens, c.outputTokens]),
      [['claude-sonnet-4-5', 1_600, 1_000, 500, 10], ['claude-haiku-4-5', 200, undefined, undefined, 20]])
  })

  test('usage from deleted requests and subagent batches counts toward the task, as Cline counts it', () => {
    const task = parseClineTask([
      { ts: 1_000, type: 'say', say: 'task', text: 'do it' },
      req(2_000, 'claude-sonnet-4-5', { tokensIn: 100, tokensOut: 10, cacheReads: 0, cacheWrites: 0 }),
      { ts: 3_000, type: 'say', say: 'deleted_api_reqs', text: JSON.stringify({ tokensIn: 300, tokensOut: 30, cacheReads: 40, cacheWrites: 50, cost: 0.01 }) },
      { ts: 4_000, type: 'say', say: 'subagent_usage', text: JSON.stringify({ tokensIn: 7, tokensOut: 8, cacheReads: 9, cacheWrites: 10, cost: 0.001 }) },
    ], 'task-2')!
    const [t] = task.turns
    assert.deepStrictEqual([t.input, t.output, t.cacheRead, t.cacheCreate, t.llmCalls], [407, 48, 49, 60, 1])
  })

  test('a Cline CLI transcript: whole-prompt input split into its parts, one turn per prompt, tool results stay in the turn', () => {
    const s = parseClineSession({
      version: 1, sessionId: 'cli-1', updated_at: '2026-12-20T10:05:00.000Z',
      messages: [
        { id: 'm1', role: 'user', content: [{ type: 'text', text: 'read the README' }] },
        { id: 'm2', role: 'assistant', ts: 1_000, modelInfo: { id: 'claude-sonnet-4-5', provider: 'anthropic' }, content: [{ type: 'tool_use', id: 't1', name: 'read_files', input: { path: '/r/README.md' } }] },
        { id: 'm3', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] },
        { id: 'm4', role: 'assistant', ts: 2_000, modelInfo: { id: 'claude-sonnet-4-5', provider: 'anthropic' }, metrics: { inputTokens: 5_000, outputTokens: 50, cacheReadTokens: 3_000, cacheWriteTokens: 1_000, cost: 0.02 }, content: [{ type: 'text', text: 'done' }] },
        { id: 'm5', role: 'user', content: [{ type: 'text', text: 'thanks' }] },
      ],
    }, 'x')!
    assert.deepStrictEqual(s.turns.map(t => t.userRequest), ['read the README', 'thanks'])
    const [t] = s.turns
    assert.deepStrictEqual([t.input, t.cacheRead, t.cacheCreate, t.output, t.totalToolCalls], [1_000, 3_000, 1_000, 50, 1])
  })

  test('a forked Cline CLI session leaves out the runs from before the fork', () => {
    const run = (id: string, ts: number) => ({ id, role: 'assistant', ts, modelInfo: { id: 'claude-sonnet-4-5' }, metrics: { inputTokens: 1_000, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, content: [] })
    const s = parseClineSession({ sessionId: 'fork-1', messages: [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'original ask' }] }, run('a1', 1_000),
      { id: 'u2', role: 'user', content: [{ type: 'text', text: 'after the fork' }] }, run('a2', 5_000),
    ] }, 'x', 3_000)!
    assert.deepStrictEqual(s.turns.map(t => [t.userRequest, t.input]), [['after the fork', 1_000]])
  })
})

suite('agentLogs billing: Copilot CLI', () => {
  test('each usage record is priced at its own model (Auto mode can switch models within a prompt)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-copilot-calls-'))
    try {
      const dir = path.join(tmp, 'b1c2d3e4-0000-4000-8000-000000000009')
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, 'events.jsonl')
      const usage = (model: string, inputTokens: number, outputTokens: number, cacheReadTokens: number) => ({
        type: 'session.usage_record', timestamp: '2026-11-24T10:00:02.000Z', data: { usage: { model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 } },
      })
      fs.writeFileSync(file, [
        { type: 'session.start', id: 'ev-0', timestamp: '2026-11-24T10:00:00.000Z', data: { context: { cwd: '/work/repo' } } },
        { type: 'user.message', id: 'ev-1', timestamp: '2026-11-24T10:00:01.000Z', data: { transformedContent: 'go' } },
        usage('claude-sonnet-4-5', 10_000, 100, 2_000),
        usage('gpt-5.5', 20_000, 200, 0),
      ].map(l => JSON.stringify(l)).join('\n') + '\n')
      const [card] = new LogReader().parseFile(file, 'copilot').map(r => r.card)
      const expected = calcTokenCostUsd(8_000, 2_000, 0, 100, 'claude-sonnet-4-5') + calcTokenCostUsd(20_000, 0, 0, 200, 'gpt-5.5')
      assert.ok(Math.abs(calcSessionCostUsd(card) - expected) < 1e-12, `${calcSessionCostUsd(card)} vs ${expected}`)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
