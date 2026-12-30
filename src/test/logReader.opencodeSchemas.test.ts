import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader, type OpenCodeSqlFactory } from '../logReader'
import { openCodeOutputTokens } from '../openCodeDb'
import { derivedTraceKey } from '../traceIdentity'
import type { SessionSummaryCard } from '../summarizers/summarizerTypes'

// Synthetic opencode.db contents (every value invented), in both storage schemas: v1 (session,
// message, part; OpenCode 1.x) and v2 (session_v2, session_message, session_part; 2.0+). The v2
// DDL follows OpenCode's own migrations, trimmed to the columns that matter here.

type SqlDb = { run(sql: string, params?: unknown[]): void; export(): Uint8Array; close(): void }
type SqlJs = { Database: new (data?: Uint8Array) => SqlDb }

const V1 = `
  CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT NOT NULL DEFAULT '', directory TEXT NOT NULL DEFAULT '',
    model TEXT, time_created INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL DEFAULT 0,
    tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0, tokens_reasoning INTEGER NOT NULL DEFAULT 0,
    tokens_cache_read INTEGER NOT NULL DEFAULT 0, tokens_cache_write INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);`
const V2 = `
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT 'p', parent_id TEXT, slug TEXT NOT NULL DEFAULT 's',
    directory TEXT NOT NULL, title TEXT, version TEXT NOT NULL DEFAULT '2.4.3', cost REAL NOT NULL DEFAULT 0,
    tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0, tokens_reasoning INTEGER NOT NULL DEFAULT 0,
    tokens_cache_read INTEGER NOT NULL DEFAULT 0, tokens_cache_write INTEGER NOT NULL DEFAULT 0, model TEXT,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
  CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL,
    call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));`

const T = 1_790_000_000_000
const tok = (input: number, output: number, reasoning = 0, read = 0, write = 0, total?: number) =>
  ({ input, output, reasoning, cache: { read, write }, ...(total === undefined ? {} : { total }) })

suite('LogReader: OpenCode database, both storage schemas', () => {
  let SQL: SqlJs
  let dataDir: string
  let origEnv: string | undefined
  suiteSetup(async () => {
    const dir = path.dirname(require.resolve('sql.js'))
    SQL = await (require('sql.js') as (c: { locateFile: (f: string) => string }) => Promise<SqlJs>)({ locateFile: f => path.join(dir, f) })
  })
  setup(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-schemas-'))
    origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = dataDir
  })
  teardown(() => {
    if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
    else process.env['OPENCODE_DATA_DIR'] = origEnv
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  const scan = (build: (db: SqlDb) => void): SessionSummaryCard[] => {
    const db = new SQL.Database()
    build(db)
    fs.writeFileSync(path.join(dataDir, 'opencode.db'), Buffer.from(db.export()))
    db.close()
    return new LogReader({ sqlFactory: SQL as unknown as OpenCodeSqlFactory }).scanOpenCode().map(r => r.card)
  }
  const v1Session = (db: SqlDb, id: string, opts: { parent?: string; title?: string; created?: number } = {}) =>
    db.run(`INSERT INTO session (id, parent_id, title, directory, model, time_created) VALUES (?, ?, ?, '/work/repo', ?, ?)`,
      [id, opts.parent ?? null, opts.title ?? '', JSON.stringify({ id: 'claude-sonnet-4-5', providerID: 'anthropic' }), opts.created ?? T])
  const v1Msg = (db: SqlDb, id: string, sid: string, at: number, data: Record<string, unknown>) =>
    db.run('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)', [id, sid, at, JSON.stringify({ time: { created: at }, ...data })])
  const v1Part = (db: SqlDb, id: string, mid: string, sid: string, at: number, data: Record<string, unknown>) =>
    db.run('INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)', [id, mid, sid, at, JSON.stringify(data)])
  const v2Session = (db: SqlDb, id: string, opts: { parent?: string; title?: string; created?: number } = {}) =>
    db.run(`INSERT INTO session_v2 (id, parent_id, directory, title, model, time_created, time_updated) VALUES (?, ?, '/work/repo', ?, ?, ?, ?)`,
      [id, opts.parent ?? null, opts.title ?? null, JSON.stringify({ id: 'gpt-5.3-codex', providerID: 'openai' }), opts.created ?? T, opts.created ?? T])
  let seq = 0
  const v2Msg = (db: SqlDb, id: string, sid: string, type: string, at: number, data: Record<string, unknown> = {}) =>
    db.run('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, sid, type, seq++, at, at, JSON.stringify({ time: { created: at }, ...data })])

  test('a v2 database: per-call tokens with reasoning added, the served model, tools from session_part, compaction counted', () => {
    const cards = scan(db => {
      db.run(V2)
      v2Session(db, 'ses_v2', { title: 'Fix the bug' })
      v2Msg(db, 'msg_u1', 'ses_v2', 'user', T, { text: 'fix the failing test' })
      v2Msg(db, 'msg_a1', 'ses_v2', 'assistant', T + 1000, {
        model: { id: 'claude-opus-4-1', providerID: 'anthropic' }, finish: 'tool-calls',
        tokens: tok(100, 40, 10, 5000, 300), time: { created: T + 1000, completed: T + 3000 },
        content: [{ type: 'tool', id: 'call_1', name: 'read', state: { status: 'completed', input: { filePath: '/work/repo/a.ts' }, content: [{ type: 'text', text: 'ok' }] }, time: { created: T + 2000 } }],
      })
      db.run(`INSERT INTO session_part VALUES ('msg_a1', 'ses_v2', 0, 'tool', 'call_2', ${T + 2500}, ${T + 2500}, ?)`,
        [JSON.stringify({ type: 'tool', id: 'call_2', name: 'edit', state: { status: 'completed', input: { filePath: '/work/repo/a.ts' }, content: [{ type: 'text', text: 'edited' }] }, time: { created: T + 2500 } })])
      // The same tool written both inline and as a part (a message rewritten after its tools moved) counts once.
      db.run(`INSERT INTO session_part VALUES ('msg_a1', 'ses_v2', 1, 'tool', 'call_1', ${T + 2000}, ${T + 2000}, ?)`,
        [JSON.stringify({ type: 'tool', id: 'call_1', name: 'read', state: { status: 'completed', input: { filePath: '/work/repo/a.ts' } }, time: { created: T + 2000 } })])
      v2Msg(db, 'msg_c1', 'ses_v2', 'compaction', T + 3500, { status: 'completed', reason: 'auto', summary: '…', tokens: tok(2000, 500), model: { id: 'claude-opus-4-1', providerID: 'anthropic' } })
      v2Msg(db, 'msg_a2', 'ses_v2', 'assistant', T + 4000, { model: { id: 'claude-opus-4-1', providerID: 'anthropic' }, finish: 'stop', tokens: tok(50, 20, 0, 5300, 0), time: { created: T + 4000, completed: T + 5000 } })
      v2Msg(db, 'msg_i1', 'ses_v2', 'idle', T + 5000, { outcome: 'succeeded' })
    })
    assert.strictEqual(cards.length, 1)
    const c = cards[0]
    assert.strictEqual(c.sessionId, derivedTraceKey('opencode', 'ses_v2', 'msg_u1'))
    assert.strictEqual(c.userRequest, 'fix the failing test')
    assert.strictEqual(c.model, 'claude-opus-4-1', 'the model that served the calls, not the session default')
    assert.strictEqual(c.outputTokens, 50 + 500 + 20, 'v2 output excludes reasoning, so it is added')
    assert.strictEqual(c.inputTokens, (100 + 5000 + 300) + 2000 + (50 + 5300))
    assert.strictEqual(c.cacheReadTokens, 10_300)
    assert.strictEqual(c.turns, 3)
    assert.deepStrictEqual(c.toolCounts, { read: 1, edit: 1 })
    assert.deepStrictEqual(c.filesChanged, ['/work/repo/a.ts'])
    assert.deepStrictEqual(c.timeline.filter(e => e.type === 'llm').map(e => e.label), ['Turn 1', 'Compaction', 'Turn 2'])
    assert.strictEqual(c.durationMs, 5000)
  })

  test('v2 turns: a prompt typed while the turn is still running joins it; one after the turn ended opens a new one', () => {
    const cards = scan(db => {
      db.run(V2)
      v2Session(db, 'ses_t')
      v2Msg(db, 'msg_u1', 'ses_t', 'user', T, { text: 'first' })
      v2Msg(db, 'msg_a1', 'ses_t', 'assistant', T + 1, { finish: 'tool-calls', tokens: tok(1, 1) })
      v2Msg(db, 'msg_u2', 'ses_t', 'user', T + 2, { text: 'also do this' })
      v2Msg(db, 'msg_a2', 'ses_t', 'assistant', T + 3, { finish: 'stop', tokens: tok(1, 1) })
      v2Msg(db, 'msg_i1', 'ses_t', 'idle', T + 4, { outcome: 'succeeded' })
      v2Msg(db, 'msg_u3', 'ses_t', 'user', T + 10, { text: 'next' })
      v2Msg(db, 'msg_a3', 'ses_t', 'assistant', T + 11, { finish: 'stop', tokens: tok(1, 1) })
    })
    assert.deepStrictEqual(cards.map(c => [c.sessionId, c.userRequest, c.turns]), [
      [derivedTraceKey('opencode', 'ses_t', 'msg_u1'), 'first', 2],
      [derivedTraceKey('opencode', 'ses_t', 'msg_u3'), 'next', 1],
    ])
  })

  test('v1: a message that made several steps counts every step, not just the last', () => {
    const cards = scan(db => {
      db.run(V1)
      v1Session(db, 'ses_1')
      v1Msg(db, 'msg_u1', 'ses_1', T, { role: 'user' })
      // tokens holds only the last step (OpenCode overwrites it per step).
      v1Msg(db, 'msg_a1', 'ses_1', T + 1000, { role: 'assistant', parentID: 'msg_u1', modelID: 'gpt-5.3', time: { created: T + 1000, completed: T + 9000 }, tokens: tok(30, 5, 0, 900, 0) })
      v1Part(db, 'prt_1', 'msg_a1', 'ses_1', T + 4000, { type: 'step-finish', tokens: tok(100, 20, 0, 0, 800) })
      v1Part(db, 'prt_2', 'msg_a1', 'ses_1', T + 9000, { type: 'step-finish', tokens: tok(30, 5, 0, 900, 0) })
    })
    const c = cards[0]
    assert.strictEqual(c.outputTokens, 25)
    assert.strictEqual(c.inputTokens, 130 + 900 + 800)
    assert.strictEqual(c.turns, 2)
    assert.strictEqual(c.model, 'gpt-5.3', 'the message\'s own model, not the session\'s')
    const llm = c.timeline.filter(e => e.type === 'llm')
    assert.deepStrictEqual(llm.map(e => [e.timestamp, e.durationMs]), [[new Date(T + 1000).toISOString(), 3000], [new Date(T + 4000).toISOString(), 5000]])
  })

  test('reasoning: added to output unless the record\'s total shows output already holds it', () => {
    // From OpenCode's 2026-04 fix: output excludes reasoning, total = everything.
    assert.strictEqual(openCodeOutputTokens({ input: 10, output: 20, reasoning: 5, cacheRead: 100, cacheWrite: 0, total: 135 }), 25)
    // Before it: output included reasoning, total = input + cache + output.
    assert.strictEqual(openCodeOutputTokens({ input: 10, output: 25, reasoning: 5, cacheRead: 100, cacheWrite: 0, total: 135 }), 25)
    // No total recorded: reasoning is added.
    assert.strictEqual(openCodeOutputTokens({ input: 10, output: 20, reasoning: 5, cacheRead: 0, cacheWrite: 0 }), 25)
    const cards = scan(db => {
      db.run(V1)
      v1Session(db, 'ses_r')
      v1Msg(db, 'msg_u', 'ses_r', T, { role: 'user' })
      v1Msg(db, 'msg_a', 'ses_r', T + 1, { role: 'assistant', parentID: 'msg_u', tokens: tok(10, 25, 5, 100, 0, 135) })
    })
    assert.strictEqual(cards[0].outputTokens, 25)
  })

  test('a child (subagent) session\'s calls are folded into the root turn running when they were made', () => {
    const cards = scan(db => {
      db.run(V1)
      v1Session(db, 'root', { title: 'Root' })
      v1Session(db, 'child', { parent: 'root', title: 'Explore the repo', created: T + 61_000 })
      v1Session(db, 'grandchild', { parent: 'child', title: 'Deeper', created: T + 62_000 })
      v1Msg(db, 'u1', 'root', T, { role: 'user' })
      v1Msg(db, 'a1', 'root', T + 1000, { role: 'assistant', parentID: 'u1', tokens: tok(10, 1) })
      v1Msg(db, 'u2', 'root', T + 60_000, { role: 'user' })
      v1Msg(db, 'a2', 'root', T + 60_500, { role: 'assistant', parentID: 'u2', tokens: tok(20, 2) })
      v1Msg(db, 'cu', 'child', T + 61_000, { role: 'user' })
      v1Msg(db, 'ca', 'child', T + 61_500, { role: 'assistant', parentID: 'cu', modelID: 'claude-haiku-4-5', tokens: tok(300, 30) })
      v1Msg(db, 'gu', 'grandchild', T + 62_000, { role: 'user' })
      v1Msg(db, 'ga', 'grandchild', T + 62_500, { role: 'assistant', parentID: 'gu', tokens: tok(4000, 400) })
    })
    assert.deepStrictEqual(cards.map(c => c.conversationId), ['root', 'root'], 'children are not traces of their own')
    assert.deepStrictEqual(cards.map(c => c.outputTokens), [1, 2 + 30 + 400])
    assert.strictEqual(cards[1].subagentCount, 2)
    assert.deepStrictEqual(cards[1].timeline.filter(e => e.type === 'llm').map(e => e.label), ['Turn 1', 'Subagent: Explore the repo', 'Subagent: Deeper'])
    assert.strictEqual(cards[1].model, 'claude-sonnet-4-5', 'ranked by token weight: the grandchild ran on the session model')
  })

  test('a session copied to v2 is read from v2 alone, so a turn the schemas split differently counts once; v1-only sessions still count', () => {
    const cards = scan(db => {
      db.run(V1)
      db.run(V2)
      // Copied: same session and message ids in both schemas. In v1 msg_u2 opens a turn; in v2 it
      // follows a step that stopped for tool calls, so it joins msg_u1's turn.
      v1Session(db, 'ses_c')
      v1Msg(db, 'msg_u1', 'ses_c', T, { role: 'user' })
      v1Msg(db, 'msg_a1', 'ses_c', T + 1, { role: 'assistant', parentID: 'msg_u1', tokens: tok(10, 1) })
      v1Msg(db, 'msg_u2', 'ses_c', T + 100, { role: 'user' })
      v1Msg(db, 'msg_a2', 'ses_c', T + 101, { role: 'assistant', parentID: 'msg_u2', tokens: tok(20, 2) })
      v2Session(db, 'ses_c')
      v2Msg(db, 'msg_u1', 'ses_c', 'user', T)
      v2Msg(db, 'msg_a1', 'ses_c', 'assistant', T + 1, { finish: 'tool-calls', tokens: tok(10, 1) })
      v2Msg(db, 'msg_u2', 'ses_c', 'user', T + 100)
      v2Msg(db, 'msg_a2', 'ses_c', 'assistant', T + 101, { finish: 'stop', tokens: tok(20, 2) })
      v2Msg(db, 'msg_a3', 'ses_c', 'assistant', T + 200, { finish: 'stop', tokens: tok(30, 3) })
      // Only in v1.
      v1Session(db, 'ses_old', { created: T - 1000 })
      v1Msg(db, 'msg_o1', 'ses_old', T - 1000, { role: 'user' })
      v1Msg(db, 'msg_o2', 'ses_old', T - 999, { role: 'assistant', parentID: 'msg_o1', tokens: tok(7, 7) })
    })
    const copied = cards.filter(c => c.conversationId === 'ses_c')
    assert.deepStrictEqual(copied.map(c => c.sessionId), [derivedTraceKey('opencode', 'ses_c', 'msg_u1')])
    assert.strictEqual(copied[0].inputTokens, 60, 'every call once')
    assert.deepStrictEqual(cards.filter(c => c.conversationId === 'ses_old').map(c => c.outputTokens), [7])
  })

  test('a child copied to v2 before its parent is still folded into the parent\'s turn, once', () => {
    const cards = scan(db => {
      db.run(V1)
      db.run(V2)
      v1Session(db, 'root', { title: 'Root' })
      v1Msg(db, 'u1', 'root', T, { role: 'user' })
      v1Msg(db, 'a1', 'root', T + 1, { role: 'assistant', parentID: 'u1', tokens: tok(10, 1) })
      v1Session(db, 'child', { parent: 'root', created: T + 2 })
      v1Msg(db, 'cu', 'child', T + 2, { role: 'user' })
      v1Msg(db, 'ca', 'child', T + 3, { role: 'assistant', parentID: 'cu', tokens: tok(100, 10) })
      v2Session(db, 'child', { parent: 'root', created: T + 2 })
      v2Msg(db, 'cu', 'child', 'user', T + 2)
      v2Msg(db, 'ca', 'child', 'assistant', T + 3, { finish: 'stop', tokens: tok(100, 10) })
    })
    assert.deepStrictEqual(cards.map(c => [c.conversationId, c.outputTokens, c.subagentCount]), [['root', 11, 1]])
  })

  test('grep\'s and glob\'s path (the directory searched) is not a file read', () => {
    const cards = scan(db => {
      db.run(V1)
      v1Session(db, 'ses_g')
      v1Msg(db, 'u', 'ses_g', T, { role: 'user' })
      v1Msg(db, 'a', 'ses_g', T + 1, { role: 'assistant', parentID: 'u', tokens: tok(1, 1) })
      v1Part(db, 'p1', 'a', 'ses_g', T + 2, { type: 'tool', tool: 'grep', callID: 'c1', state: { status: 'completed', input: { pattern: 'x', path: '/work/repo/src' } } })
      v1Part(db, 'p2', 'a', 'ses_g', T + 3, { type: 'tool', tool: 'read', callID: 'c2', state: { status: 'completed', input: { filePath: '/work/repo/src/a.ts' } } })
    })
    assert.deepStrictEqual(cards[0].filesRead, ['/work/repo/src/a.ts'])
  })
  const v2Row = (db: SqlDb, id: string, sid: string, type: string, seqNo: number, at: number, data: Record<string, unknown> = {}) =>
    db.run('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, sid, type, seqNo, at, at, JSON.stringify({ time: { created: at }, ...data })])
  const forkColumns = (db: SqlDb) => { db.run('ALTER TABLE session_v2 ADD COLUMN fork_session_id TEXT'); db.run('ALTER TABLE session_v2 ADD COLUMN fork_boundary TEXT') }
  const parentHistory = (db: SqlDb) => {
    v2Session(db, 'ses_p', { created: T })
    v2Row(db, 'p_u1', 'ses_p', 'user', 1, T, { text: 'build it' })
    v2Row(db, 'p_a1', 'ses_p', 'assistant', 2, T + 1, { finish: 'stop', tokens: tok(1000, 100) })
    v2Row(db, 'p_u2', 'ses_p', 'user', 3, T + 2, { text: 'and test it' })
    v2Row(db, 'p_a2', 'ses_p', 'assistant', 4, T + 3, { finish: 'stop', tokens: tok(2000, 200) })
  }

  test('a v2 fork leaves out the history it copied from its parent: through the boundary message, or before it', () => {
    for (const [boundary, expected] of [['through', [['ses_f', 'try another way', 30]]], ['before', [['ses_f', 'and test it', 200], ['ses_f', 'try another way', 30]]]] as const) {
      const cards = scan(db => {
        db.run(V2)
        forkColumns(db)
        parentHistory(db)
        v2Session(db, 'ses_f', { created: T + 100 })
        db.run('UPDATE session_v2 SET fork_session_id = ?, fork_boundary = ? WHERE id = ?', ['ses_p', JSON.stringify({ type: boundary, messageID: boundary === 'through' ? 'p_a2' : 'p_u2' }), 'ses_f'])
        // The copies: new ids, the parent's seq and times.
        v2Row(db, 'f_1', 'ses_f', 'user', 1, T, { text: 'build it' })
        v2Row(db, 'f_2', 'ses_f', 'assistant', 2, T + 1, { finish: 'stop', tokens: tok(1000, 100) })
        if (boundary === 'through') {
          v2Row(db, 'f_3', 'ses_f', 'user', 3, T, { text: 'and test it' })
          v2Row(db, 'f_4', 'ses_f', 'assistant', 4, T + 3, { finish: 'stop', tokens: tok(2000, 200) })
        } else {
          // Forked before "and test it": the fork asks it again, its own rows.
          v2Row(db, 'f_3', 'ses_f', 'user', 3, T + 101, { text: 'and test it' })
          v2Row(db, 'f_4', 'ses_f', 'assistant', 4, T + 102, { finish: 'stop', tokens: tok(2000, 200) })
        }
        v2Row(db, 'f_5', 'ses_f', 'user', 5, T + 110, { text: 'try another way' })
        v2Row(db, 'f_6', 'ses_f', 'assistant', 6, T + 111, { finish: 'stop', tokens: tok(300, 30) })
      })
      assert.deepStrictEqual(cards.filter(c => c.conversationId === 'ses_f').map(c => [c.conversationId, c.userRequest, c.outputTokens]), expected, boundary)
      assert.deepStrictEqual(cards.filter(c => c.conversationId === 'ses_p').map(c => c.outputTokens), [100, 200], `${boundary}: the parent keeps its own`)
    }
  })

  test('a fork whose parent is gone leaves out the rows created before the fork', () => {
    const cards = scan(db => {
      db.run(V2)
      forkColumns(db)
      v2Session(db, 'ses_f', { created: T + 100 })
      db.run('UPDATE session_v2 SET fork_session_id = ?, fork_boundary = ? WHERE id = ?', ['gone', JSON.stringify({ type: 'through', messageID: 'x' }), 'ses_f'])
      v2Row(db, 'f_1', 'ses_f', 'user', 1, T, { text: 'build it' })
      v2Row(db, 'f_2', 'ses_f', 'assistant', 2, T + 1, { finish: 'stop', tokens: tok(1000, 100) })
      v2Row(db, 'f_3', 'ses_f', 'user', 3, T + 110, { text: 'mine' })
      v2Row(db, 'f_4', 'ses_f', 'assistant', 4, T + 111, { finish: 'stop', tokens: tok(300, 30) })
    })
    assert.deepStrictEqual(cards.map(c => [c.userRequest, c.outputTokens]), [['mine', 30]])
  })

  test('claude-agent calls that Claude Code\'s own transcript records count there, not again here', () => {
    const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-claude-agent-'))
    const saved = process.env['CLAUDE_CONFIG_DIR']
    try {
      fs.mkdirSync(path.join(claudeDir, 'projects', '-work-repo'), { recursive: true })
      fs.writeFileSync(path.join(claudeDir, 'projects', '-work-repo', 'claude-session-1.jsonl'), '')
      process.env['CLAUDE_CONFIG_DIR'] = claudeDir
      const model = { id: 'claude-sonnet-4-5', providerID: 'claude-agent' }
      const cards = scan(db => {
        db.run(V2)
        v2Session(db, 'ses_c')
        v2Msg(db, 'u1', 'ses_c', 'user', T, { text: 'via claude code' })
        // Linked inline, to a transcript that is read: no calls here.
        v2Msg(db, 'a1', 'ses_c', 'assistant', T + 1, { model, finish: 'tool-calls', tokens: tok(1000, 100), content: [{ type: 'text', text: 'hi', native: { sessionID: 'claude-session-1', messageID: 'uuid-1' } }] })
        // Linked only in session_part (newer OpenCode), same transcript: no calls here either.
        v2Msg(db, 'a2', 'ses_c', 'assistant', T + 2, { model, finish: 'tool-calls', tokens: tok(2000, 200), content: [] })
        db.run(`INSERT INTO session_part VALUES ('a2', 'ses_c', 0, 'text', NULL, ${T + 2}, ${T + 2}, ?)`, [JSON.stringify({ type: 'text', text: 'x', native: { sessionID: 'claude-session-1' } })])
        // Linked to a transcript that isn't there: counted here.
        v2Msg(db, 'a3', 'ses_c', 'assistant', T + 3, { model, finish: 'stop', tokens: tok(3000, 300), content: [{ type: 'text', text: 'x', native: { sessionID: 'other' } }] })
      })
      assert.deepStrictEqual(cards.map(c => [c.userRequest, c.outputTokens]), [['via claude code', 300]])
    } finally {
      if (saved === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = saved
      fs.rmSync(claudeDir, { recursive: true, force: true })
    }
  })
})
