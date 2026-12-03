import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader, copilotChatModelTotals } from '../logReader'
import { traceKey } from '../traceIdentity'

// Synthetic Copilot Chat (VS Code) delta logs, no real user data. The log replays VS Code's own
// operations on the chat object: kind 0 (whole object), 1 (set at k), 2 (push at k, after cutting
// the array to `i` items when `i` is given), 3 (delete k).

function writeJsonl(filePath: string, lines: unknown[]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
}
const T0 = 1_777_000_000_000
const req = (id: string, ts: number, extra: Record<string, unknown> = {}) => ({ requestId: id, timestamp: ts, message: { text: `prompt ${id}` }, modelId: 'copilot/auto', ...extra })
const initial = (requests: unknown[] = []) => ({ kind: 0, v: { version: 3, creationDate: T0, sessionId: 'chat', requests, inputState: { selectedModel: { id: 'copilot/auto' } } } })
const push = (requests: unknown[], i?: number) => (i === undefined ? { kind: 2, k: ['requests'], v: requests } : { kind: 2, k: ['requests'], v: requests, i })
const set = (k: unknown[], v: unknown) => ({ kind: 1, k, v })

suite('LogReader: Copilot Chat delta log replay', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-copilot-replay-')) })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }) })
  const parse = (lines: unknown[], name = 'chat.jsonl') => {
    const f = path.join(tmp, name)
    writeJsonl(f, lines)
    return new LogReader().parseFile(f, 'copilot_vscode').map(r => r.card)
  }

  test('requests already in the kind 0 object (a compacted log) are read', () => {
    const cards = parse([initial([req('r1', T0, { completionTokens: 40 }), req('r2', T0 + 1000)]), set(['requests', 1, 'completionTokens'], 7)])
    assert.deepStrictEqual(cards.map(c => c.sessionId), [traceKey('copilot', 'r1'), traceKey('copilot', 'r2')])
    assert.deepStrictEqual(cards.map(c => c.outputTokens), [40, 7])
  })

  test('a later kind 0 starts over from its own requests', () => {
    const cards = parse([initial(), push([req('r1', T0)]), set(['requests', 0, 'completionTokens'], 5), initial([req('r1', T0, { completionTokens: 9 })])])
    assert.strictEqual(cards.length, 1)
    assert.strictEqual(cards[0].outputTokens, 9)
  })

  test('a push with i cuts the array to i requests first, so later sets address the new positions', () => {
    const cards = parse([
      initial(), push([req('r1', T0), req('r2', T0 + 1000)]),
      // r2 is replaced by r3 (VS Code truncates to i, then appends).
      push([req('r3', T0 + 2000)], 1),
      set(['requests', 1, 'completionTokens'], 11),
    ])
    assert.deepStrictEqual(cards.map(c => c.sessionId), [traceKey('copilot', 'r1'), traceKey('copilot', 'r3')])
    assert.strictEqual(cards[1].outputTokens, 11)
  })

  test('a set of the whole requests array or one request replaces it; deleting requests clears them', () => {
    let cards = parse([initial(), push([req('r1', T0)]), set(['requests'], [req('r9', T0 + 5, { completionTokens: 3 })])])
    assert.deepStrictEqual(cards.map(c => [c.sessionId, c.outputTokens]), [[traceKey('copilot', 'r9'), 3]])
    cards = parse([initial(), push([req('r1', T0), req('r2', T0 + 1)]), set(['requests', 1], req('r5', T0 + 2, { completionTokens: 4 }))], 'b.jsonl')
    assert.deepStrictEqual(cards.map(c => c.sessionId), [traceKey('copilot', 'r1'), traceKey('copilot', 'r5')])
    cards = parse([initial(), push([req('r1', T0)]), { kind: 3, k: ['requests'] }], 'c.jsonl')
    assert.strictEqual(cards.length, 0)
  })

  test('deleting one request leaves its slot (later updates keep their positions) and drops its trace', () => {
    const cards = parse([
      initial(), push([req('r1', T0), req('r2', T0 + 1), req('r3', T0 + 2)]),
      { kind: 3, k: ['requests', 1] },
      set(['requests', 2, 'completionTokens'], 33),
    ])
    assert.deepStrictEqual(cards.map(c => [c.sessionId, c.outputTokens]), [[traceKey('copilot', 'r1'), 0], [traceKey('copilot', 'r3'), 33]])
  })

  test('an auto request with no resolvedModel takes the chat\'s model', () => {
    const [c] = parse([{ kind: 0, v: { version: 3, creationDate: T0, sessionId: 'chat', requests: [], inputState: { selectedModel: { id: 'copilot/gpt-5.3', metadata: { family: 'gpt-5.3' } } } } }, push([req('r1', T0)]), set(['requests', 0, 'completionTokens'], 1)])
    assert.strictEqual(c.model, 'gpt-5.3')
  })

  test('promptTokens (the last call\'s prompt) is the input; resolvedModel names an auto request\'s model; tool rounds are its calls', () => {
    const cards = parse([
      initial(), push([req('r1', T0)]),
      set(['requests', 0, 'result'], { timings: { totalElapsed: 9000 }, metadata: { promptTokens: 47_637, outputTokens: 300, resolvedModel: 'gpt-5.3-codex', toolCallRounds: [{}, {}, {}] } }),
      set(['requests', 0, 'completionTokens'], 2_344),
      set(['requests', 0, 'promptTokens'], 47_637),
    ])
    const c = cards[0]
    assert.strictEqual(c.inputTokens, 47_637)
    assert.strictEqual(c.outputTokens, 2_344, 'the request\'s output over all calls, not the last call\'s')
    assert.strictEqual(c.model, 'gpt-5.3-codex')
    assert.strictEqual(c.turns, 3)
    assert.strictEqual(c.durationMs, 9000)
  })

  test('an explicitly chosen model is kept over resolvedModel', () => {
    const [c] = parse([initial(), push([req('r1', T0, { modelId: 'copilot/claude-sonnet-4.5' })]), set(['requests', 0, 'result'], { metadata: { resolvedModel: 'claude-sonnet-4-5-20250929' } }), set(['requests', 0, 'completionTokens'], 1)])
    assert.strictEqual(c.model, 'claude-sonnet-4.5')
  })

  test('modelTotals, when present, give the whole request\'s input, cache and output', () => {
    const [c] = parse([
      initial(), push([req('r1', T0)]),
      set(['requests', 0, 'promptTokens'], 50_000),
      set(['requests', 0, 'completionTokens'], 900),
      set(['requests', 0, 'modelTotals'], [{ model: 'gpt-5.3', inputTokens: 400_000, cachedTokens: 350_000, outputTokens: 800 }, { model: 'gpt-5.3-mini', inputTokens: 10_000, cachedTokens: 0, outputTokens: 100 }]),
    ])
    assert.strictEqual(c.inputTokens, 410_000, 'card input includes the cache')
    assert.strictEqual(c.cacheReadTokens, 350_000)
    assert.strictEqual(c.outputTokens, 900)
  })

  test('a whole-file .json snapshot reads the same request token fields; one without them stays partial', () => {
    const f = path.join(tmp, 'snap.json')
    fs.writeFileSync(f, JSON.stringify({
      version: 3, creationDate: T0, lastMessageDate: T0 + 5000, sessionId: 'snap',
      requests: [
        req('r1', T0, { completionTokens: 120, promptTokens: 9000, result: { metadata: { resolvedModel: 'gpt-5.3-codex', toolCallRounds: [{}, {}] } } }),
        req('r2', T0 + 1000, { modelId: 'copilot/gpt-4o' }),
      ],
    }))
    const cards = new LogReader().parseFile(f, 'copilot_vscode_json').map(r => r.card)
    assert.deepStrictEqual(cards.map(c => [c.model, c.inputTokens, c.outputTokens, c.turns, c.sourceRank]), [
      ['gpt-5.3-codex', 9000, 120, 2, 2],
      ['gpt-4o', 0, 0, 1, 1],
    ])
  })

  test('copilotChatModelTotals: cache inside input (Copilot engine) or beside it (Claude agent SDK)', () => {
    assert.deepStrictEqual(copilotChatModelTotals([{ inputTokens: 1000, cachedTokens: 800, outputTokens: 5 }]), { input: 200, cached: 800, output: 5 })
    assert.deepStrictEqual(copilotChatModelTotals([{ inputTokens: 50, cachedTokens: 800, outputTokens: 5 }]), { input: 50, cached: 800, output: 5 })
    // The Claude agent host reports Anthropic's input_tokens (cache apart), keyed by the SDK's model id.
    assert.deepStrictEqual(copilotChatModelTotals([{ model: 'claude-sonnet-4-5-20250929', inputTokens: 8000, cachedTokens: 3000, outputTokens: 5 }]), { input: 8000, cached: 3000, output: 5 })
    // Copilot's own Claude ids are dotted, and its input includes the cache.
    assert.deepStrictEqual(copilotChatModelTotals([{ model: 'claude-sonnet-4.5', inputTokens: 8000, cachedTokens: 3000, outputTokens: 5 }]), { input: 5000, cached: 3000, output: 5 })
    assert.strictEqual(copilotChatModelTotals(undefined), undefined)
    assert.strictEqual(copilotChatModelTotals([]), undefined)
  })
})

suite('LogReader: Copilot Chat in windows with no folder open', () => {
  let home: string
  const saved: Record<string, string | undefined> = {}
  setup(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-copilot-empty-'))
    for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME']) saved[k] = process.env[k]
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.APPDATA = path.join(home, 'AppData')
    process.env.XDG_CONFIG_HOME = path.join(home, '.config')
  })
  teardown(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    fs.rmSync(home, { recursive: true, force: true })
  })

  test('globalStorage/emptyWindowChatSessions logs are found, parsed and watched', () => {
    const user = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Code', 'User')
      : process.platform === 'win32' ? path.join(home, 'AppData', 'Code', 'User')
      : path.join(home, '.config', 'Code', 'User')
    fs.mkdirSync(path.join(user, 'workspaceStorage'), { recursive: true })
    const f = path.join(user, 'globalStorage', 'emptyWindowChatSessions', 'e2ada8d3.jsonl')
    writeJsonl(f, [initial(), push([req('r1', T0, { completionTokens: 12 })])])
    const reader = new LogReader()
    const meta = reader.collectFileMeta().filter(m => m.agentKey === 'copilot_vscode')
    assert.deepStrictEqual(meta.map(m => m.filePath), [f])
    assert.ok(reader.getWatchDirs().includes(path.dirname(f)))
    const cards = reader.parseFile(f, 'copilot_vscode').map(r => r.card)
    assert.deepStrictEqual(cards.map(c => [c.sessionId, c.outputTokens, c.workspace]), [[traceKey('copilot', 'r1'), 12, '']])
  })
})
