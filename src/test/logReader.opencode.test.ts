import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader, type OpenCodeSqlFactory } from '../logReader'
import { derivedTraceKey } from '../traceIdentity'

// ── In-memory sql.js fixture ──────────────────────────────────────────────────

type SqlDb = {
  run(sql: string, params?: unknown[]): void
  exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>
  export(): Uint8Array
  close(): void
}

async function makeOpenCodeSqlFactory(): Promise<{ factory: OpenCodeSqlFactory; createDb: () => SqlDb }> {
  const sqlJsDir = path.dirname(require.resolve('sql.js'))
  const initSqlJs = require('sql.js') as (cfg: { locateFile: (f: string) => string }) => Promise<{ Database: new (data?: Buffer | Uint8Array) => SqlDb }>
  const SQL = await initSqlJs({ locateFile: (f: string) => path.join(sqlJsDir, f) })
  return {
    factory: SQL as unknown as OpenCodeSqlFactory,
    createDb: () => new SQL.Database(),
  }
}

// Matches the actual OpenCode database schema (confirmed 2026-06-10).
const OPENCODE_SCHEMA = `
  CREATE TABLE session (
    id               TEXT PRIMARY KEY,
    parent_id        TEXT,
    title            TEXT NOT NULL DEFAULT '',
    directory        TEXT NOT NULL DEFAULT '',
    model            TEXT,
    time_created     INTEGER NOT NULL DEFAULT 0,
    time_updated     INTEGER NOT NULL DEFAULT 0,
    tokens_input     INTEGER NOT NULL DEFAULT 0,
    tokens_output    INTEGER NOT NULL DEFAULT 0,
    tokens_reasoning INTEGER NOT NULL DEFAULT 0,
    tokens_cache_read  INTEGER NOT NULL DEFAULT 0,
    tokens_cache_write INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE message (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL DEFAULT 0,
    data       TEXT NOT NULL
  );
`

function insertSession(db: SqlDb, id: string, opts: {
  parentId?: string | null
  title?: string
  directory?: string
  model?: string
  timeCreated?: number
  tokIn?: number; tokOut?: number; tokReasoning?: number
  tokCacheRead?: number; tokCacheWrite?: number
} = {}) {
  db.run(
    `INSERT INTO session
      (id, parent_id, title, directory, model, time_created, tokens_input,
       tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, opts.parentId ?? null, opts.title ?? '', opts.directory ?? '/workspace',
      opts.model ?? JSON.stringify({ id: 'claude-sonnet-4-6', providerID: 'anthropic' }),
      opts.timeCreated ?? 1704067200000,  // 2024-01-01T00:00:00.000Z
      opts.tokIn ?? 1000, opts.tokOut ?? 200, opts.tokReasoning ?? 0,
      opts.tokCacheRead ?? 500, opts.tokCacheWrite ?? 100,
    ],
  )
}

function insertMessage(db: SqlDb, id: string, sessionId: string, role: 'user' | 'assistant') {
  db.run('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
    [id, sessionId, 1704067200000, JSON.stringify({ role })])
}

// ── Tests ─────────────────────────────────────────────────────────────────────

suite('LogReader — OpenCode', () => {
  let factory: OpenCodeSqlFactory
  let createDb: () => SqlDb

  suiteSetup(async () => {
    const result = await makeOpenCodeSqlFactory()
    factory = result.factory
    createDb = result.createDb
  })

  test('reads session from DB with correct token aggregation', async () => {
    const db = createDb()
    db.run(OPENCODE_SCHEMA)

    insertSession(db, 'sess-1', {
      title: 'Fix the bug', directory: '/my/project',
      model: JSON.stringify({ id: 'claude-sonnet-4-6', providerID: 'anthropic' }),
      timeCreated: 1704067200000,
      tokIn: 1800, tokOut: 350, tokReasoning: 50, tokCacheRead: 800, tokCacheWrite: 100,
    })
    insertMessage(db, 'msg-u1', 'sess-1', 'user')
    insertMessage(db, 'msg-a1', 'sess-1', 'assistant')
    insertMessage(db, 'msg-a2', 'sess-1', 'assistant')

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-db-'))
    fs.writeFileSync(path.join(dataDir, 'opencode.db'), Buffer.from(db.export()))
    db.close()
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = dataDir

    try {
      const reader = new LogReader({ sqlFactory: factory })
      const results = reader.scanOpenCode()
      // One trace per turn (a user message and the replies to it), grouped by the session.
      const sess = results.find(r => r.card.conversationId === 'sess-1')
      assert.ok(sess, 'session should be found')
      assert.strictEqual(sess!.card.source, 'opencode')
      assert.strictEqual(sess!.card.sessionId, derivedTraceKey('opencode', 'sess-1', 'msg-u1'))
      assert.strictEqual(sess!.card.derived, true)
      assert.strictEqual(sess!.card.model, 'claude-sonnet-4-6')
      assert.strictEqual(sess!.card.userRequest, 'Fix the bug')
      assert.strictEqual(sess!.workspace, '/my/project')
      assert.strictEqual(sess!.card.turns, 2)  // 2 assistant messages
      // inputTokens = tokIn + tokCacheRead + tokCacheWrite = 1800 + 800 + 100 = 2700
      assert.strictEqual(sess!.card.inputTokens, 2700)
      // outputTokens = tokOut + tokReasoning = 350 + 50 = 400
      assert.strictEqual(sess!.card.outputTokens, 400)
      assert.strictEqual(sess!.card.cacheReadTokens, 800)
      assert.strictEqual(sess!.card.cacheCreateTokens, 100)
      assert.strictEqual(sess!.card.startTime, '2024-01-01T00:00:00.000Z')
    } finally {
      if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
      else process.env['OPENCODE_DATA_DIR'] = origEnv
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  test('one trace per turn: replies follow their parentID, with their own token counts', async () => {
    const db = createDb()
    db.run(OPENCODE_SCHEMA)
    insertSession(db, 'sess-2', { title: 'Two turns', tokIn: 999, tokOut: 99 })
    const msg = (id: string, created: number, data: Record<string, unknown>) =>
      db.run('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)', [id, 'sess-2', created, JSON.stringify(data)])
    msg('u1', 1704067200000, { role: 'user', time: { created: 1704067200000 } })
    msg('a1', 1704067201000, { role: 'assistant', parentID: 'u1', time: { created: 1704067201000, completed: 1704067203000 }, tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 50, write: 0 } } })
    msg('u2', 1704067260000, { role: 'user', time: { created: 1704067260000 } })
    msg('a2', 1704067261000, { role: 'assistant', parentID: 'u2', time: { created: 1704067261000, completed: 1704067262000 }, tokens: { input: 200, output: 20, reasoning: 0, cache: { read: 0, write: 30 } } })
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-db-'))
    fs.writeFileSync(path.join(dataDir, 'opencode.db'), Buffer.from(db.export()))
    db.close()
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = dataDir
    try {
      const cards = new LogReader({ sqlFactory: factory }).scanOpenCode().map(r => r.card)
      assert.deepStrictEqual(cards.map(c => c.sessionId), [derivedTraceKey('opencode', 'sess-2', 'u1'), derivedTraceKey('opencode', 'sess-2', 'u2')])
      assert.deepStrictEqual(cards.map(c => c.outputTokens), [15, 20])
      assert.deepStrictEqual(cards.map(c => c.inputTokens), [150, 230])
      assert.deepStrictEqual(cards.map(c => c.startTime), ['2024-01-01T00:00:00.000Z', '2024-01-01T00:01:00.000Z'])
      assert.deepStrictEqual(cards.map(c => c.durationMs), [3000, 2000])
    } finally {
      if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
      else process.env['OPENCODE_DATA_DIR'] = origEnv
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  test('a WAL write that changes no session reports nothing; one that changes a session reports only that one', async () => {
    const write = (mutate: (db: SqlDb) => void, dbFile: string) => {
      const db = createDb()
      db.run(OPENCODE_SCHEMA)
      insertSession(db, 'sess-a', { title: 'A' })
      insertMessage(db, 'msg-ua', 'sess-a', 'user')
      insertMessage(db, 'msg-aa', 'sess-a', 'assistant')
      insertSession(db, 'sess-b', { title: 'B' })
      insertMessage(db, 'msg-ub', 'sess-b', 'user')
      insertMessage(db, 'msg-ab', 'sess-b', 'assistant')
      mutate(db)
      fs.writeFileSync(dbFile, Buffer.from(db.export()))
      db.close()
    }
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-wal-'))
    const dbFile = path.join(dataDir, 'opencode.db')
    const walFile = dbFile + '-wal'
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = dataDir
    try {
      write(() => {}, dbFile)
      const reader = new LogReader({ sqlFactory: factory })
      assert.strictEqual(reader.scanOpenCode().length, 2)
      // OpenCode touches its WAL (a write to some other table): nothing about either session changed.
      fs.writeFileSync(walFile, 'x')
      const later = Date.now() / 1000 + 5
      fs.utimesSync(walFile, later, later)
      assert.deepStrictEqual(reader.scanOpenCode(), [])
      // Session B gets another reply: only B is reported.
      write(db => insertMessage(db, 'msg-ab2', 'sess-b', 'assistant'), dbFile)
      fs.utimesSync(walFile, later + 5, later + 5)
      assert.deepStrictEqual(reader.scanOpenCode().map(r => r.card.conversationId), ['sess-b'])
    } finally {
      if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
      else process.env['OPENCODE_DATA_DIR'] = origEnv
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  test('a subagent session (parent_id set) is not a trace of its own', async () => {
    const db = createDb()
    db.run(OPENCODE_SCHEMA)

    insertSession(db, 'root-1', { title: 'Root', tokIn: 500 })
    insertSession(db, 'child-1', { parentId: 'root-1', title: 'Subagent', tokIn: 200 })
    insertMessage(db, 'msg-r', 'root-1', 'assistant')
    insertMessage(db, 'msg-c', 'child-1', 'assistant')

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-db-'))
    fs.writeFileSync(path.join(dataDir, 'opencode.db'), Buffer.from(db.export()))
    db.close()
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = dataDir

    try {
      const reader = new LogReader({ sqlFactory: factory })
      const results = reader.scanOpenCode()
      const ids = results.map(r => r.card.conversationId)
      assert.ok(ids.includes('root-1'), 'root session should be present')
      assert.ok(!ids.includes('child-1'), 'subagent session should be excluded')
    } finally {
      if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
      else process.env['OPENCODE_DATA_DIR'] = origEnv
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  test('reads only the database: no sqlFactory, or a database that fails to open, yields nothing (no JSON fallback with other keys)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-fallback-'))
    const msgDir = path.join(tmpDir, 'storage', 'message')
    fs.mkdirSync(msgDir, { recursive: true })
    // The JSON message files older OpenCode storage kept beside the database: read as a fallback
    // they keyed each session once ('session'), started 1970 — keys no database read produces.
    fs.writeFileSync(path.join(msgDir, 'msg-a.json'), JSON.stringify({
      role: 'assistant', session_id: 'fallback-sess', id: 'claude-sonnet-4-6',
      tokens: { input: 600, output: 120, reasoning: 0, cache: { read: 200, write: 50 } },
    }))
    // Not a database: opening it fails.
    fs.writeFileSync(path.join(tmpDir, 'opencode.db'), 'not a database')
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = tmpDir
    try {
      assert.deepStrictEqual(new LogReader().scanOpenCode(), [])
      const reader = new LogReader({ sqlFactory: factory })
      assert.deepStrictEqual(reader.scanOpenCode(), [])
      assert.ok(!Object.keys(reader.exportFileState()).some(k => path.basename(k) === 'opencode.db'),
        'a failed read is not recorded, so the next scan retries it')
    } finally {
      if (origEnv === undefined) delete process.env['OPENCODE_DATA_DIR']
      else process.env['OPENCODE_DATA_DIR'] = origEnv
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('returns no results when OPENCODE_DATA_DIR does not exist', () => {
    const origEnv = process.env['OPENCODE_DATA_DIR']
    process.env['OPENCODE_DATA_DIR'] = '/nonexistent/path/opencode'
    try {
      const reader = new LogReader({ sqlFactory: factory })
      assert.strictEqual(reader.scanOpenCode().length, 0)
    } finally {
      process.env['OPENCODE_DATA_DIR'] = origEnv
    }
  })
})
