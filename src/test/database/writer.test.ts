import * as assert from 'assert'
import * as path from 'path'
import type * as vscode from 'vscode'
import { SCHEMA_SQL } from '../../database/schema'
import { DatabaseWriter } from '../../database/writer'
import { calcTokenCostUsd } from '../../pricing'
import type { SessionSummaryCard } from '../../summarizers/summarizerTypes'
import type { SqlStatement } from '../../database/db'
import { traceKey, claudeInteractionKey } from '../../traceIdentity'
import { sessionsVersion } from '../../database/sessionsVersion'

// ── Helpers ───────────────────────────────────────────────────────────────────

type SqlDb = {
  run(sql: string, params?: unknown[]): void
  exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>
  prepare(sql: string): SqlStatement
  export(): Uint8Array
  close(): void
}

async function openInMemoryDb(): Promise<SqlDb> {
  // Locate the sql.js WASM binary relative to the package entry point.
  const sqlJsDir = path.dirname(require.resolve('sql.js'))
  const initSqlJs = require('sql.js') as (cfg: { locateFile: (f: string) => string }) => Promise<{ Database: new () => SqlDb }>
  const SQL = await initSqlJs({ locateFile: (f: string) => path.join(sqlJsDir, f) })
  const db = new SQL.Database()
  db.run(SCHEMA_SQL)
  return db
}

function makeCard(overrides: Partial<SessionSummaryCard> = {}): SessionSummaryCard {
  return {
    sessionId: 'sess-1',
    traceId: 'trace-1',
    source: 'claude_code',
    dataSource: 'otel',
    workspace: '',
    userRequest: 'test prompt',
    model: 'claude-sonnet',
    turns: 2,
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 500,
    cacheCreateTokens: 100,
    cacheHitRate: 0.5,
    durationMs: 5000,
    startTime: '2024-01-01T00:00:00.000Z',
    filesRead: ['a.ts'],
    filesSearched: [],
    filesChanged: ['b.ts'],
    filesWritten: [],
    filesChangedNote: undefined,
    toolCounts: { Bash: 3 },
    totalToolCalls: 3,
    totalLlmCalls: 2,
    errors: 0,
    outcome: 'text_response',
    timeline: [],
    backgroundSpans: [],
    loopSignals: [],
    ...overrides,
  }
}

function makeStorageUri(tag = 'test'): vscode.Uri {
  return require('vscode').Uri.file(`/tmp/traceroost-${tag}`)
}

function queryInt(db: SqlDb, sql: string): number {
  const result = db.exec(sql)
  return result[0]?.values[0]?.[0] as number ?? 0
}

function queryValue(db: SqlDb, sql: string): unknown {
  const result = db.exec(sql)
  return result[0]?.values[0]?.[0]
}

function countRows(db: SqlDb, table: string): number {
  return queryInt(db, `SELECT COUNT(*) FROM ${table}`)
}

// ── Tests ─────────────────────────────────────────────────────────────────────

suite('DatabaseWriter', () => {
  test('writeSession inserts one row into sessions for a minimal card', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(makeCard(), 'ws-root')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 1)
    db.close()
  })

  test('enqueue prefers a non-empty card.workspace over the fallback workspace argument', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({ workspace: '/Users/devuser/projects/core' })
    w.enqueue(card, '/Users/devuser/some-other-open-folder')
    await w.drain()
    assert.strictEqual(card.workspace, '/Users/devuser/projects/core')
    assert.strictEqual(queryValue(db, `SELECT workspace FROM sessions WHERE session_id = 'sess-1'`), '/Users/devuser/projects/core')
    db.close()
  })

  test('enqueue falls back to the workspace argument when card.workspace is empty', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({ workspace: '' })
    w.enqueue(card, '/Users/devuser/some-open-folder')
    await w.drain()
    assert.strictEqual(card.workspace, '/Users/devuser/some-open-folder')
    assert.strictEqual(queryValue(db, `SELECT workspace FROM sessions WHERE session_id = 'sess-1'`), '/Users/devuser/some-open-folder')
    db.close()
  })

  test('writing the same session twice does not create duplicate rows', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(makeCard(), 'ws-root')
    await w.drain()
    w.enqueue(makeCard({ model: 'claude-opus' }), 'ws-root')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 1)
    db.close()
  })

  test('timeline_entries has correct count after a write', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({
      timeline: [
        { type: 'llm', spanId: 'sp-1', label: 'LLM', durationMs: 100, isError: false, timestamp: '' },
        { type: 'tool', spanId: 'sp-2', label: 'Bash', durationMs: 50, isError: false, timestamp: '' },
      ],
    })
    w.enqueue(card, 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'timeline_entries'), 2)
    db.close()
  })

  test('edit_details rows are created for entries that have editDetails', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({
      timeline: [{
        type: 'tool', spanId: 'sp-1', label: 'Edit', durationMs: 50, isError: false, timestamp: '',
        editDetails: [
          { filePath: 'src/foo.ts', toolName: 'Edit' },
          { filePath: 'src/bar.ts', toolName: 'Edit' },
        ],
      }],
    })
    w.enqueue(card, 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'timeline_entries'), 1)
    assert.strictEqual(countRows(db, 'edit_details'), 2)
    db.close()
  })

  test('each edit_details row points at its own timeline entry (prepared-statement row ids)', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const entry = (spanId: string, files: string[]) => ({
      type: 'tool' as const, spanId, label: 'Edit', durationMs: 1, isError: false, timestamp: '',
      editDetails: files.map(filePath => ({ filePath, toolName: 'Edit' })),
    })
    w.enqueue(makeCard({ sessionId: 'a', timeline: [entry('a1', ['x.ts']), entry('a2', []), entry('a3', ['y.ts', 'z.ts'])] }), 'ws')
    w.enqueue(makeCard({ sessionId: 'b', timeline: [entry('b1', ['w.ts'])] }), 'ws')
    await w.drain()
    const rows = db.exec(`SELECT te.span_id, ed.file_path FROM edit_details ed
      JOIN timeline_entries te ON te.id = ed.timeline_entry_id ORDER BY ed.id`)[0].values
    assert.deepStrictEqual(rows, [['a1', 'x.ts'], ['a3', 'y.ts'], ['a3', 'z.ts'], ['b1', 'w.ts']])
    db.close()
  })

  test('writes keep working after export() (which frees every prepared statement)', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const tl = [{ type: 'llm' as const, spanId: 'sp', label: 'LLM', durationMs: 1, isError: false, timestamp: '' }]
    w.enqueue(makeCard({ sessionId: 's1', timeline: tl }), 'ws')
    await w.drain()
    db.export()
    w.enqueue(makeCard({ sessionId: 's2', timeline: tl }), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 2)
    assert.strictEqual(countRows(db, 'timeline_entries'), 2)
    db.close()
  })

  test('a write that fails part-way is rolled back whole', async () => {
    const db = await openInMemoryDb()
    const logs: string[] = []
    const w = new DatabaseWriter(db, makeStorageUri(), (m) => logs.push(m))
    const bad = makeCard({
      sessionId: 'bad',
      timeline: [
        { type: 'llm', spanId: 'ok', label: 'LLM', durationMs: 1, isError: false, timestamp: '' },
        // NOT NULL span_id — fails on the second row, after the session row and one entry.
        { type: 'llm', spanId: null as unknown as string, label: 'LLM', durationMs: 1, isError: false, timestamp: '' },
      ],
    })
    w.enqueue(bad, 'ws')
    await w.drain()
    assert.ok(logs.some(m => m.includes('write error for session bad')))
    assert.strictEqual(countRows(db, 'sessions'), 0)
    assert.strictEqual(countRows(db, 'timeline_entries'), 0)
    // The connection is still usable afterwards.
    w.enqueue(makeCard({ sessionId: 'good' }), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 1)
    db.close()
  })

  test('re-writing a session with fewer entries removes stale entries', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({
      timeline: [
        { type: 'llm', spanId: 'sp-1', label: 'LLM', durationMs: 100, isError: false, timestamp: '' },
        { type: 'tool', spanId: 'sp-2', label: 'Bash', durationMs: 50, isError: false, timestamp: '' },
        { type: 'tool', spanId: 'sp-3', label: 'Read', durationMs: 30, isError: false, timestamp: '' },
      ],
    })
    w.enqueue(card, 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'timeline_entries'), 3)

    const smaller = makeCard({ timeline: [{ type: 'llm', spanId: 'sp-1', label: 'LLM', durationMs: 100, isError: false, timestamp: '' }] })
    w.enqueue(smaller, 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'timeline_entries'), 1)
    db.close()
  })

  test('blob files are written for string fields at or above the threshold', async () => {
    const written: string[] = []
    const fakeFs = {
      stat:      () => Promise.reject(new Error('not found')),
      writeFile: (_uri: vscode.Uri) => { written.push(_uri.path); return Promise.resolve() },
    }
    const db = await openInMemoryDb()
    const longText = 'x'.repeat(600)
    const card = makeCard({
      timeline: [{
        type: 'llm', spanId: 'sp-blob', label: 'LLM', durationMs: 100,
        isError: false, timestamp: '', responseText: longText,
      }],
    })
    const w = new DatabaseWriter(db, makeStorageUri('blob'), () => {}, fakeFs as unknown as typeof import('vscode').workspace.fs)
    w.enqueue(card, 'ws')
    await w.drain()
    assert.ok(written.some(p => p.includes('sp-blob-response.txt')), 'response blob not written')
    db.close()
  })

  test('blob files are not re-written when they already exist', async () => {
    const writeCount = { n: 0 }
    const fakeFs = {
      stat:      () => Promise.resolve({}),  // file exists
      writeFile: () => { writeCount.n++; return Promise.resolve() },
    }
    const db = await openInMemoryDb()
    const longText = 'x'.repeat(600)
    const card = makeCard({
      timeline: [{
        type: 'llm', spanId: 'sp-exists', label: 'LLM', durationMs: 100,
        isError: false, timestamp: '', responseText: longText,
      }],
    })
    const w = new DatabaseWriter(db, makeStorageUri('exists'), () => {}, fakeFs as unknown as typeof import('vscode').workspace.fs)
    w.enqueue(card, 'ws')
    await w.drain()
    assert.strictEqual(writeCount.n, 0, 'should not write when file already exists')
    db.close()
  })

  test('write failure is caught and does not throw from enqueue', async () => {
    const logs: string[] = []
    const db = await openInMemoryDb()
    db.close()  // close to force SQL errors on next use

    const w = new DatabaseWriter(db, makeStorageUri(), (msg) => logs.push(msg))
    let threw = false
    try {
      w.enqueue(makeCard(), 'ws')
      await w.drain()
    } catch {
      threw = true
    }
    assert.ok(!threw, 'enqueue/drain should not throw on DB error')
    assert.ok(logs.length > 0, 'error should be logged')
  })

  test('clearAll leaves all three tables empty', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const card = makeCard({
      timeline: [{
        type: 'tool', spanId: 'sp-1', label: 'Edit', durationMs: 10,
        isError: false, timestamp: '',
        editDetails: [{ filePath: 'x.ts' }],
      }],
    })
    w.enqueue(card, 'ws')
    await w.drain()
    assert.ok(countRows(db, 'sessions') > 0)

    w.clearAll()
    assert.strictEqual(countRows(db, 'sessions'), 0)
    assert.strictEqual(countRows(db, 'timeline_entries'), 0)
    assert.strictEqual(countRows(db, 'edit_details'), 0)
    db.close()
  })

  test('a card enqueued while a write is in flight across clearAll is still written', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const fakeFs = {
      stat:      () => Promise.reject(new Error('not found')),
      writeFile: () => held,
    }
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('clear-race'), () => {}, fakeFs as unknown as typeof import('vscode').workspace.fs)
    w.enqueue(makeCard({
      sessionId: 'old',
      timeline: [{ type: 'llm', spanId: 'sp-old', label: 'LLM', durationMs: 1, isError: false, timestamp: '', responseText: 'x'.repeat(600) }],
    }), 'ws')
    await new Promise(resolve => setImmediate(resolve))  // the drain is now awaiting the blob write
    w.clearAll()
    w.enqueue(makeCard({ sessionId: 'new' }), 'ws')
    release()
    await w.drain()
    const rows = db.exec('SELECT session_id FROM sessions')
    assert.deepStrictEqual(rows[0]?.values.map(r => r[0]) ?? [], ['new'])
    db.close()
  })

  test('cost_usd for a single-model session matches pricing the aggregate totals at that model', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('cost-single'), () => {})
    const card = makeCard({
      model: 'claude-opus-4',
      inputTokens: 1000, cacheReadTokens: 500, cacheCreateTokens: 100, outputTokens: 200,
      timeline: [
        { type: 'llm', spanId: 'sp-1', label: 'LLM', model: 'claude-opus-4', durationMs: 100, isError: false, timestamp: '', inputTokens: 600, cacheReadTokens: 300, cacheCreateTokens: 60, outputTokens: 120 },
        { type: 'llm', spanId: 'sp-2', label: 'LLM', model: 'claude-opus-4', durationMs: 100, isError: false, timestamp: '', inputTokens: 400, cacheReadTokens: 200, cacheCreateTokens: 40, outputTokens: 80 },
      ],
    })
    w.enqueue(card, 'ws')
    await w.drain()
    const expected = calcTokenCostUsd(400, 500, 100, 200, 'claude-opus-4')
    const actual = queryValue(db, `SELECT cost_usd FROM sessions WHERE session_id = 'sess-1'`) as number
    assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`)
    db.close()
  })

  test('cost_usd for a multi-model session prices each LLM call at its own model, not the aggregate at one model', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('cost-multi'), () => {})
    // A session where a Task-tool subagent runs on a cheap model while the main
    // loop runs on an expensive one — mirrors real Claude Code sessions.
    const card = makeCard({
      model: 'claude-opus-4',       // dominant model (higher token weight)
      models: ['claude-opus-4', 'claude-haiku-4-5'],
      inputTokens: 1100, cacheReadTokens: 0, cacheCreateTokens: 0, outputTokens: 300,
      timeline: [
        { type: 'llm', spanId: 'sp-opus', label: 'LLM', model: 'claude-opus-4', durationMs: 100, isError: false, timestamp: '', inputTokens: 1000, outputTokens: 200 },
        { type: 'llm', spanId: 'sp-haiku', label: 'LLM', model: 'claude-haiku-4-5', durationMs: 100, isError: false, timestamp: '', inputTokens: 100, outputTokens: 100 },
      ],
    })
    w.enqueue(card, 'ws')
    await w.drain()

    const wrongIfPricedAsOneModel = calcTokenCostUsd(1100, 0, 0, 300, 'claude-opus-4')
    const correct = calcTokenCostUsd(1000, 0, 0, 200, 'claude-opus-4')
      + calcTokenCostUsd(100, 0, 0, 100, 'claude-haiku-4-5')

    const actual = queryValue(db, `SELECT cost_usd FROM sessions WHERE session_id = 'sess-1'`) as number
    assert.ok(Math.abs(actual - correct) < 1e-9, `expected ${correct}, got ${actual}`)
    assert.notStrictEqual(actual, wrongIfPricedAsOneModel, 'must not price every token at the dominant model\'s rate')
    db.close()
  })

  test('models column round-trips as JSON', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('models-col'), () => {})
    w.enqueue(makeCard({ model: 'claude-opus-4', models: ['claude-opus-4', 'claude-haiku-4-5'] }), 'ws')
    await w.drain()
    const raw = queryValue(db, `SELECT models FROM sessions WHERE session_id = 'sess-1'`) as string
    assert.deepStrictEqual(JSON.parse(raw), ['claude-opus-4', 'claude-haiku-4-5'])
    db.close()
  })

  test('models column defaults to [model] when the card has no models array', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('models-default'), () => {})
    w.enqueue(makeCard({ model: 'claude-sonnet' }), 'ws')
    await w.drain()
    const raw = queryValue(db, `SELECT models FROM sessions WHERE session_id = 'sess-1'`) as string
    assert.deepStrictEqual(JSON.parse(raw), ['claude-sonnet'])
    db.close()
  })
})

// ── Source precedence (stable trace identity) ──────────────────────────────
// A turn's OTEL card and its transcript card carry the same canonical key, so they are one row:
// a lower source rank never replaces a higher one, within a rank the newer card wins.

suite('DatabaseWriter — source precedence on one key', () => {
  const KEY = traceKey('claude', 'prompt-aaaa-1111')
  const otelCard = (overrides: Partial<SessionSummaryCard> = {}) => makeCard({
    sessionId: KEY, traceId: 'otel-trace-1', dataSource: 'otel', sourceRank: 3,
    claudeSessionId: 'claude-session-uuid', conversationId: 'claude-session-uuid', ...overrides,
  })
  const logCard = (overrides: Partial<SessionSummaryCard> = {}) => makeCard({
    sessionId: KEY, traceId: KEY, dataSource: 'log', sourceRank: 2,
    conversationId: 'claude-session-uuid', inputTokens: 900, ...overrides,
  })

  test('transcript then OTEL: one row, the OTEL card wins and stays on a transcript re-scan', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(logCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'log')
    w.enqueue(otelCard(), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 1)
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'otel')
    assert.strictEqual(queryInt(db, 'SELECT source_rank FROM sessions'), 3)
    // The transcript is re-read (it grew, or the process restarted): a lower rank never downgrades.
    w.enqueue(logCard({ inputTokens: 950, subagentCount: 2 }), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 1)
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'otel')
    assert.strictEqual(queryInt(db, 'SELECT input_tokens FROM sessions'), 1000)
    // …but what only the transcript knows is kept on the row.
    assert.strictEqual(queryInt(db, 'SELECT subagent_count FROM sessions'), 2)
    db.close()
  })

  test('a transcript card queued right after a higher-rank OTEL card does not displace it before it is written', async () => {
    // Codex 0.17x in the extension: the turn's OTEL card is stored early (keyed, no usage yet:
    // rank 1), its usage arrives (rank 3) and the transcript scan lands before that write drains.
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ sourceRank: 1, inputTokens: 0, outputTokens: 0 }), 'ws')
    await w.drain()
    // Both arrive while the writer is busy with another trace, so they queue together.
    w.enqueue(makeCard({ sessionId: 'another-trace', traceId: 'another-trace' }), 'ws')
    w.enqueue(otelCard({ filesChanged: ['/ws/hello.txt'] }), 'ws')
    w.enqueue(logCard({ gitBranch: 'main' }), 'ws')
    await w.drain()
    const where = `FROM sessions WHERE session_id = '${KEY}'`
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'otel')
    assert.strictEqual(queryValue(db, `SELECT files_changed ${where}`), '["/ws/hello.txt"]')
    // What only the transcript knows still reaches the row.
    assert.strictEqual(queryValue(db, `SELECT git_branch ${where}`), 'main')
    db.close()
  })

  test('OTEL with no usage yet (partial) gives way to the full transcript; within a rank the newer card wins', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ sourceRank: 1, inputTokens: 0, outputTokens: 0 }), 'ws')
    await w.drain()
    w.enqueue(logCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'log')
    w.enqueue(logCard({ inputTokens: 1200 }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, 'SELECT input_tokens FROM sessions'), 1200)
    db.close()
  })

  test('a row written before ranks existed is ranked by inference (OTEL with usage beats a transcript)', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ sourceRank: undefined }), 'ws')
    await w.drain()
    db.run('UPDATE sessions SET source_rank = NULL')
    w.enqueue(logCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'otel')
    db.close()
  })

  test('a card whose join is still on hold is never persisted under its provisional id', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ sessionId: 'interaction-span-1', keyPending: true }), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 0)
    db.close()
  })

  test('a derived OTEL key and a transcript turn key are never merged', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ sessionId: claudeInteractionKey('claude-session-uuid', Date.parse('2024-01-01T00:00:00Z')), derived: true }), 'ws')
    w.enqueue(logCard(), 'ws')
    await w.drain()
    assert.strictEqual(countRows(db, 'sessions'), 2)
    assert.strictEqual(queryInt(db, 'SELECT COUNT(*) FROM sessions WHERE derived = 1'), 1)
    db.close()
  })

  test('the 1-hour cache writes are stored on the row and its calls, and priced into cost_usd', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const call = { type: 'llm' as const, spanId: 'c1', label: 'LLM', model: 'claude-sonnet-5', durationMs: 0, isError: false, timestamp: '',
      inputTokens: 1_100, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 1_000, cacheCreate1hTokens: 800 }
    w.enqueue(logCard({ model: 'claude-sonnet-5', inputTokens: 1_100, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 1_000, cacheCreate1hTokens: 800, timeline: [call] }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, 'SELECT cache_create_1h_tokens FROM sessions'), 800)
    assert.strictEqual(queryInt(db, 'SELECT cache_create_1h_tokens FROM timeline_entries'), 800)
    // 100 uncached at $2, 200 5-minute writes at $2.50, 800 1-hour writes at $4 (2x input).
    const expected = (100 * 2 + 200 * 2.5 + 800 * 4) / 1e6
    assert.ok(Math.abs((queryValue(db, 'SELECT cost_usd FROM sessions') as number) - expected) < 1e-12)
    db.close()
  })

  test('a transcript that loses to the OTEL row gives it the 1-hour split, only when both count the same writes', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard({ cacheCreateTokens: 100 }), 'ws')
    await w.drain()
    w.enqueue(logCard({ cacheCreateTokens: 99, cacheCreate1hTokens: 90 }), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT cache_create_1h_tokens FROM sessions'), null, 'different writes: not taken')
    const before = queryValue(db, 'SELECT cost_usd FROM sessions') as number
    w.enqueue(logCard({ cacheCreateTokens: 100, cacheCreate1hTokens: 90 }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, 'SELECT cache_create_1h_tokens FROM sessions'), 90)
    assert.strictEqual(queryValue(db, 'SELECT data_source FROM sessions'), 'otel')
    // A second re-read of the same transcript changes nothing.
    const sonnet = queryValue(db, 'SELECT cost_usd FROM sessions') as number
    w.enqueue(logCard({ cacheCreateTokens: 100, cacheCreate1hTokens: 90 }), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT cost_usd FROM sessions'), sonnet)
    assert.ok(sonnet >= before)
    db.close()
  })

  test('the backfilled 1-hour split adds its surcharge to the stored cost, once', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    const priced = { model: 'claude-sonnet-5', inputTokens: 1_100, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 1_000 }
    w.enqueue(otelCard(priced), 'ws')
    await w.drain()
    const before = queryValue(db, 'SELECT cost_usd FROM sessions') as number
    w.enqueue(logCard({ ...priced, cacheCreate1hTokens: 800 }), 'ws')
    await w.drain()
    // 800 writes move from $2.50 to $4.00 per million (claude-sonnet-5: 2x its $2 input).
    const after = queryValue(db, 'SELECT cost_usd FROM sessions') as number
    assert.ok(Math.abs(after - before - 800 * 1.5 / 1e6) < 1e-12, `${after - before}`)
    w.enqueue(logCard({ ...priced, cacheCreate1hTokens: 800 }), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, 'SELECT cost_usd FROM sessions'), after, 'and only once')
    db.close()
  })

  test('a transcript queued behind the OTEL card carries its 1-hour split onto it', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(makeCard({ sessionId: 'another-trace', traceId: 'another-trace' }), 'ws')
    w.enqueue(otelCard({ cacheCreateTokens: 100 }), 'ws')
    w.enqueue(logCard({ cacheCreateTokens: 100, cacheCreate1hTokens: 70 }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, `SELECT cache_create_1h_tokens FROM sessions WHERE session_id = '${KEY}'`), 70)
    db.close()
  })
})

suite('DatabaseWriter — a partial OTEL copy of a Claude turn', () => {
  // The collector started while the turn was running: OTEL saw req_3 only, the transcript all three.
  const KEY = traceKey('claude', 'prompt-bbbb-2222')
  const call = (requestId: string, input: number) =>
    ({ type: 'llm' as const, spanId: `s-${requestId}`, label: 'Response', inputTokens: input, outputTokens: 10, durationMs: 0, isError: false, timestamp: '2024-01-01T00:00:00.000Z', requestId })
  const otelCard = (o: Partial<SessionSummaryCard> = {}) => makeCard({
    sessionId: KEY, traceId: 'otel-trace-2', dataSource: 'otel', sourceRank: 3, inputTokens: 300, cacheReadTokens: 0, cacheCreateTokens: 0,
    totalLlmCalls: 1, timeline: [call('req_3', 300)], ...o,
  })
  const logCard = (o: Partial<SessionSummaryCard> = {}) => makeCard({
    sessionId: KEY, traceId: KEY, dataSource: 'log', sourceRank: 2, inputTokens: 600, cacheReadTokens: 0, cacheCreateTokens: 0,
    totalLlmCalls: 3, timeline: [call('req_1', 100), call('req_2', 200), call('req_3', 300)], ...o,
  })
  const where = `FROM sessions WHERE session_id = '${KEY}'`

  test('OTEL then transcript: the transcript replaces the partial OTEL row, and a re-sent OTEL card keeps it', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(otelCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'otel')
    w.enqueue(logCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'log')
    assert.strictEqual(queryInt(db, `SELECT input_tokens ${where}`), 600)
    assert.strictEqual(queryInt(db, "SELECT COUNT(*) FROM timeline_entries WHERE request_id IS NOT NULL"), 3)
    w.enqueue(otelCard({ durationMs: 6000 }), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'log')
    db.close()
  })

  test('transcript then OTEL: the partial OTEL card never replaces the stored transcript', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(logCard(), 'ws')
    await w.drain()
    w.enqueue(otelCard(), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'log')
    assert.strictEqual(queryInt(db, `SELECT input_tokens ${where}`), 600)
    db.close()
  })

  test('queued together: the transcript wins over the partial OTEL card either way round', async () => {
    for (const order of [['otel', 'log'], ['log', 'otel']]) {
      const db = await openInMemoryDb()
      const w = new DatabaseWriter(db, makeStorageUri(), () => {})
      w.enqueue(makeCard({ sessionId: 'another-trace', traceId: 'another-trace' }), 'ws')
      for (const o of order) w.enqueue(o === 'otel' ? otelCard() : logCard(), 'ws')
      await w.drain()
      assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'log', order.join(' then '))
      db.close()
    }
  })

  test('a whole OTEL copy (every transcript call present) still wins by rank', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(logCard(), 'ws')
    await w.drain()
    w.enqueue(otelCard({ inputTokens: 600, totalLlmCalls: 3, timeline: logCard().timeline }), 'ws')
    await w.drain()
    assert.strictEqual(queryValue(db, `SELECT data_source ${where}`), 'otel')
    db.close()
  })
})

suite('DatabaseWriter — OTEL downgrade guard', () => {
  test('a card with fewer calls never replaces a richer stored OTEL row', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.enqueue(makeCard({ totalLlmCalls: 40, totalToolCalls: 30, inputTokens: 90_000 }), 'ws')
    await w.drain()
    w.enqueue(makeCard({ totalLlmCalls: 4, totalToolCalls: 3, inputTokens: 9_000 }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, `SELECT input_tokens FROM sessions WHERE session_id = 'sess-1'`), 90_000)
    w.enqueue(makeCard({ totalLlmCalls: 41, totalToolCalls: 30, inputTokens: 95_000 }), 'ws')
    await w.drain()
    assert.strictEqual(queryInt(db, `SELECT input_tokens FROM sessions WHERE session_id = 'sess-1'`), 95_000)
    db.close()
  })
})

suite('DatabaseWriter — unchanged rewrites are skipped', () => {
  const withTimeline = (overrides: Partial<SessionSummaryCard> = {}) => makeCard({
    timeline: [
      { type: 'llm', spanId: 'sp-a', label: 'LLM', durationMs: 10, isError: false, timestamp: 't1' },
      { type: 'tool', spanId: 'sp-b', label: 'Edit', durationMs: 5, isError: false, timestamp: 't2',
        editDetails: [{ filePath: 'x.ts', toolName: 'Edit' }] },
    ],
    ...overrides,
  })
  const timelineIds = (db: SqlDb) => JSON.stringify(db.exec('SELECT id FROM timeline_entries ORDER BY position')[0]?.values)
  const snapshot = (db: SqlDb) => JSON.stringify([
    db.exec('SELECT session_id, model, input_tokens, workspace FROM sessions ORDER BY session_id')[0]?.values,
    db.exec('SELECT session_id, span_id, position, label FROM timeline_entries ORDER BY session_id, position')[0]?.values,
    db.exec('SELECT e.file_path, t.position FROM edit_details e JOIN timeline_entries t ON t.id = e.timeline_entry_id')[0]?.values,
  ])
  async function write(w: DatabaseWriter, card: SessionSummaryCard, ws = 'ws') {
    w.enqueue(card, ws)
    await w.drain()
  }

  test('an identical card leaves its rows in place but still refreshes created_at, as a rewrite would', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    await write(w, withTimeline())
    const ids = timelineIds(db), before = snapshot(db)
    db.run('UPDATE sessions SET created_at = 0')
    await write(w, withTimeline())
    assert.strictEqual(timelineIds(db), ids, 'timeline rows were rewritten')
    assert.strictEqual(snapshot(db), before)
    assert.ok(queryInt(db, 'SELECT created_at FROM sessions') > 0, 'created_at not refreshed')
    db.close()
  })

  test('an identical card does not invalidate the listSessions() memo', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    await write(w, withTimeline())
    const v = sessionsVersion(db)
    await write(w, withTimeline())
    assert.strictEqual(sessionsVersion(db), v)
    await write(w, withTimeline({ inputTokens: 4321 }))
    assert.ok(sessionsVersion(db) > v, 'a changed card must bump the version')
    db.close()
  })

  test('any change to the card, or the fallback workspace it resolves to, is written', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    await write(w, withTimeline())
    const ids = timelineIds(db)
    await write(w, withTimeline({ inputTokens: 1234 }))
    assert.notStrictEqual(timelineIds(db), ids)
    assert.strictEqual(queryInt(db, 'SELECT input_tokens FROM sessions'), 1234)
    await write(w, withTimeline({ inputTokens: 1234 }), 'other-ws')
    assert.strictEqual(queryValue(db, 'SELECT workspace FROM sessions'), 'other-ws')
    const edited = withTimeline({ inputTokens: 1234 })
    edited.timeline[1].editDetails![0].filePath = 'y.ts'
    await write(w, edited, 'other-ws')
    assert.strictEqual(queryValue(db, 'SELECT file_path FROM edit_details'), 'y.ts')
    db.close()
  })

  test('a row deleted since (retention, clearAll) or replaced by an import is written again', async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    await write(w, withTimeline())
    const full = snapshot(db)
    db.run(`DELETE FROM sessions WHERE session_id = 'sess-1'`)
    await write(w, withTimeline())
    assert.strictEqual(snapshot(db), full)
    w.clearAll()
    await write(w, withTimeline())
    assert.strictEqual(snapshot(db), full)
    w.importCards([makeCard({ model: 'imported' })])
    await write(w, withTimeline())
    assert.strictEqual(snapshot(db), full)
    db.close()
  })

  test('a card whose blob write failed is written again next time, so the blob is retried', async () => {
    let fail = true
    const written: string[] = []
    const fakeFs = {
      stat:      (uri: vscode.Uri) => written.includes(uri.path) ? Promise.resolve({}) : Promise.reject(new Error('not found')),
      writeFile: (uri: vscode.Uri) => { if (fail) return Promise.reject(new Error('disk full')); written.push(uri.path); return Promise.resolve() },
    }
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri('blob-retry'), () => {}, fakeFs as unknown as typeof import('vscode').workspace.fs)
    const card = () => makeCard({
      timeline: [{ type: 'llm', spanId: 'sp-retry', label: 'LLM', durationMs: 1, isError: false, timestamp: '', responseText: 'x'.repeat(600) }],
    })
    await write(w, card())
    fail = false
    await write(w, card())
    assert.ok(written.some(p => p.includes('sp-retry-response.txt')))
    db.close()
  })
})

suite('DatabaseWriter — deleteSynthSession', () => {
  test("removes only the trace's synth- row, through the primary-key index", async () => {
    const db = await openInMemoryDb()
    const w = new DatabaseWriter(db, makeStorageUri(), () => {})
    w.importCards([
      makeCard({ sessionId: 'synth-aaa', traceId: 'trace-a' }),
      makeCard({ sessionId: 'real-a', traceId: 'trace-a' }),
      makeCard({ sessionId: 'synth-bbb', traceId: 'trace-b' }),
      makeCard({ sessionId: 'synthesis', traceId: 'trace-a' }),
    ])
    const v = sessionsVersion(db)
    w.deleteSynthSession('trace-none')
    assert.strictEqual(sessionsVersion(db), v, 'nothing deleted — the memo stays valid')
    w.deleteSynthSession('trace-a')
    assert.ok(sessionsVersion(db) > v)
    const ids = db.exec('SELECT session_id FROM sessions ORDER BY session_id')[0].values.map(r => r[0])
    assert.deepStrictEqual(ids, ['real-a', 'synth-bbb', 'synthesis'])
    const plan = db.exec(`EXPLAIN QUERY PLAN DELETE FROM sessions WHERE session_id >= 'synth-' AND session_id < 'synth.'
      AND session_id LIKE 'synth-%' AND trace_id = 'x'`)[0].values.map(r => String(r[3])).join(' ')
    assert.ok(!/SCAN sessions/.test(plan), plan)
    db.close()
  })
})
