import * as assert from 'assert'
import * as path from 'path'
import type * as vscode from 'vscode'
import { SCHEMA_SQL } from '../../database/schema'
import { DatabaseWriter } from '../../database/writer'
import { DatabaseReader } from '../../database/reader'
import type { SessionSummaryCard } from '../../summarizers/summarizerTypes'
import type { SqlStatement } from '../../database/db'

// ── Helpers ───────────────────────────────────────────────────────────────────

type SqlDb = {
  run(sql: string, params?: unknown[]): void
  exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>
  prepare(sql: string): SqlStatement
  export(): Uint8Array
  close(): void
}

async function openDb(): Promise<SqlDb> {
  const sqlJsDir = path.dirname(require.resolve('sql.js'))
  const initSqlJs = require('sql.js') as (cfg: { locateFile: (f: string) => string }) => Promise<{ Database: new () => SqlDb }>
  const SQL = await initSqlJs({ locateFile: (f: string) => path.join(sqlJsDir, f) })
  const db = new SQL.Database()
  db.run(SCHEMA_SQL)
  return db
}

function makeStorageUri(): vscode.Uri {
  return require('vscode').Uri.file('/tmp/traceroost-reader-test')
}

function makeCard(overrides: Partial<SessionSummaryCard> = {}): SessionSummaryCard {
  return {
    sessionId: 'sess-r1',
    traceId: 'trace-r1',
    source: 'copilot',
    dataSource: 'otel',
    workspace: '',
    userRequest: 'test request',
    model: 'gpt-4o',
    turns: 3,
    inputTokens: 2000,
    outputTokens: 400,
    cacheReadTokens: 800,
    cacheCreateTokens: 200,
    cacheHitRate: 0.4,
    durationMs: 8000,
    startTime: '2024-06-01T12:00:00.000Z',
    filesRead: ['a.ts', 'b.ts'],
    filesSearched: ['src/'],
    filesChanged: ['c.ts'],
    filesWritten: [],
    filesChangedNote: undefined,
    toolCounts: { Read: 5, Edit: 2 },
    totalToolCalls: 7,
    totalLlmCalls: 3,
    errors: 0,
    outcome: 'tool_calls',
    timeline: [
      { type: 'llm', spanId: 'sp-1', label: 'LLM', durationMs: 500, isError: false, timestamp: '2024-06-01T12:00:01.000Z', inputTokens: 1000, outputTokens: 200 },
      { type: 'tool', spanId: 'sp-2', label: 'Read', durationMs: 30, isError: false, timestamp: '2024-06-01T12:00:02.000Z',
        editDetails: [{ filePath: 'a.ts', toolName: 'Read' }] },
    ],
    backgroundSpans: [],
    loopSignals: [],
    ...overrides,
  }
}

async function seedDb(db: SqlDb, cards: SessionSummaryCard[]) {
  const w = new DatabaseWriter(db, makeStorageUri(), () => {})
  for (const c of cards) w.enqueue(c, 'ws')
  await w.drain()
}

// ── Tests ─────────────────────────────────────────────────────────────────────

suite('DatabaseReader', () => {
  test('the 1-hour cache writes round-trip on the session and its calls; older rows read without them', async () => {
    const db = await openDb()
    const call = { type: 'tool' as const, spanId: 'c1', label: 'Tool calls', durationMs: 0, isError: false, timestamp: '',
      inputTokens: 1_100, outputTokens: 5, cacheCreateTokens: 1_000, cacheCreate1hTokens: 800 }
    await seedDb(db, [
      makeCard({ sessionId: 'with-1h', cacheCreateTokens: 1_000, cacheCreate1hTokens: 800, timeline: [call] }),
      makeCard({ sessionId: 'without-1h' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const byId = new Map(reader.listSessions().map(s => [s.sessionId, s]))
    assert.strictEqual(byId.get('with-1h')!.cacheCreate1hTokens, 800)
    assert.strictEqual(byId.get('without-1h')!.cacheCreate1hTokens, undefined)
    assert.strictEqual(reader.loadSessionTimeline('with-1h')[0].cacheCreate1hTokens, 800)
    assert.strictEqual(reader.searchSessions({ limit: 10 }).sessions.find(s => s.sessionId === 'with-1h')!.cacheCreate1hTokens, 800)
    db.close()
  })

  test('language and change size round-trip; rows without them read as unknown', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'with', language: 'python', languageSecondary: 'typescript', filesChangedCount: 2, linesAdded: 10, linesRemoved: 3 }),
      makeCard({ sessionId: 'without' }),
      makeCard({ sessionId: 'unknown-lines', language: 'go', languageSecondary: null, filesChangedCount: 1 }),
    ])
    // A tampered/unknown value is not passed through as free text.
    db.run(`UPDATE sessions SET language_secondary = 'Brainfuck' WHERE session_id = 'with'`)
    const reader = new DatabaseReader(db, makeStorageUri())
    const byId = new Map(reader.listSessions().map(s => [s.sessionId, s]))
    const w = byId.get('with')!
    assert.deepStrictEqual([w.language, w.languageSecondary, w.filesChangedCount, w.linesAdded, w.linesRemoved], ['python', null, 2, 10, 3])
    const wo = byId.get('without')!
    assert.deepStrictEqual([wo.language, wo.languageSecondary, wo.filesChangedCount, wo.linesAdded], [undefined, undefined, undefined, undefined])
    const u = byId.get('unknown-lines')!
    assert.deepStrictEqual([u.language, u.languageSecondary, u.filesChangedCount, u.linesAdded, u.linesRemoved], ['go', null, 1, undefined, undefined])
    const searched = reader.searchSessions({ limit: 10 }).sessions.find(s => s.sessionId === 'with')!
    assert.strictEqual(searched.language, 'python')
    assert.strictEqual(searched.linesAdded, 10)
    db.close()
  })

  test('a row stored as none (before the non-code categories) is re-derived from its own file lists', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'docs-only', language: 'none', filesRead: ['/r/README.md'], filesChanged: ['/r/guide.md', '/r/package.json'] }),
      makeCard({ sessionId: 'no-paths', language: 'none', filesRead: [], filesChanged: [], filesWritten: [] }),
      makeCard({ sessionId: 'kept', language: 'config', languageSecondary: 'docs' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const byId = new Map(reader.listSessions().map(s => [s.sessionId, s]))
    assert.deepStrictEqual([byId.get('docs-only')!.language, byId.get('docs-only')!.languageSecondary], ['docs', 'config'])
    assert.deepStrictEqual([byId.get('no-paths')!.language, byId.get('no-paths')!.languageSecondary], ['no_files', null])
    assert.deepStrictEqual([byId.get('kept')!.language, byId.get('kept')!.languageSecondary], ['config', 'docs'])
    const searched = reader.searchSessions({ limit: 10 }).sessions.find(s => s.sessionId === 'docs-only')!
    assert.strictEqual(searched.language, 'docs')
    db.close()
  })

  test('listSessions returns rows in start_time DESC order', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'a', startTime: '2024-01-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'b', startTime: '2024-03-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'c', startTime: '2024-02-01T00:00:00.000Z' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const results = reader.listSessions()
    assert.strictEqual(results[0].sessionId, 'b')
    assert.strictEqual(results[1].sessionId, 'c')
    assert.strictEqual(results[2].sessionId, 'a')
    db.close()
  })

  test('listSessions with source filter returns only matching rows', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'cop', source: 'copilot' }),
      makeCard({ sessionId: 'claude', source: 'claude_code' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const results = reader.listSessions({ source: 'claude_code' })
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].sessionId, 'claude')
    db.close()
  })

  test('sourceExtents: each source\'s oldest and newest start; localHorizonMs is the latest of the oldest', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'codex-old', source: 'codex', startTime: '2024-04-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'codex-new', source: 'codex', startTime: '2024-06-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'claude-1', source: 'claude_code', startTime: '2024-05-10T00:00:00.000Z' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const ext = reader.sourceExtents()
    assert.deepStrictEqual(ext.get('codex'), { oldestMs: Date.parse('2024-04-01T00:00:00.000Z'), newestMs: Date.parse('2024-06-01T00:00:00.000Z') })
    assert.deepStrictEqual(ext.get('claude_code'), { oldestMs: Date.parse('2024-05-10T00:00:00.000Z'), newestMs: Date.parse('2024-05-10T00:00:00.000Z') })
    // Claude's history only reaches back to May 10 — nothing before it is claimed complete.
    assert.strictEqual(reader.localHorizonMs(), Date.parse('2024-05-10T00:00:00.000Z'))
    db.close()
  })

  test('git_branch round-trips, and a higher-rank card without one (OTEL) keeps the transcript\'s', async () => {
    const db = await openDb()
    await seedDb(db, [makeCard({ sessionId: 'k1', source: 'claude_code', dataSource: 'log', sourceRank: 2, gitBranch: 'feature/y' })])
    await seedDb(db, [makeCard({ sessionId: 'k1', source: 'claude_code', dataSource: 'otel', sourceRank: 3 })])
    await seedDb(db, [makeCard({ sessionId: 'k2', source: 'copilot' })])
    const reader = new DatabaseReader(db, makeStorageUri())
    const byId = new Map(reader.listSessions().map(c => [c.sessionId, c]))
    assert.strictEqual(byId.get('k1')?.dataSource, 'otel')
    assert.strictEqual(byId.get('k1')?.gitBranch, 'feature/y')
    assert.strictEqual(byId.get('k2')?.gitBranch, undefined)
    db.close()
  })

  test('skills round-trip, and an OTEL card replacing the transcript row keeps them', async () => {
    const skills = { available: [{ name: 'deploy', descriptionTokens: 30, scope: 'project' as const }], descriptionTokens: 30, loads: [{ name: 'deploy', timestamp: 't', tokens: 500, scope: 'project' as const }] }
    const db = await openDb()
    await seedDb(db, [makeCard({ sessionId: 'k1', source: 'claude_code', dataSource: 'log', sourceRank: 2, skills })])
    await seedDb(db, [makeCard({ sessionId: 'k1', source: 'claude_code', dataSource: 'otel', sourceRank: 3 })])
    await seedDb(db, [makeCard({ sessionId: 'k2', source: 'copilot' })])
    const reader = new DatabaseReader(db, makeStorageUri())
    const byId = new Map(reader.listSessions().map(c => [c.sessionId, c]))
    assert.strictEqual(byId.get('k1')?.dataSource, 'otel')
    assert.deepStrictEqual(byId.get('k1')?.skills, skills)
    assert.strictEqual(byId.get('k2')?.skills, undefined)
    db.close()
  })

  test('listSessions with since filter excludes old rows', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'old', startTime: '2024-01-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'new', startTime: '2024-06-01T00:00:00.000Z' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const cutoff = Date.parse('2024-03-01T00:00:00.000Z')
    const results = reader.listSessions({ since: cutoff })
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].sessionId, 'new')
    db.close()
  })

  // sessionRepository.ts's `limit: Infinity` convention ("bypass the cap", used by org reconcile
  // to see every retained session) must not reach the raw SQL string as `LIMIT Infinity` — SQLite
  // parses that as an unresolved column reference and throws "no such column: Infinity".
  test('listSessions with limit: Infinity returns every row, not just none', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'a', startTime: '2024-01-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'b', startTime: '2024-02-01T00:00:00.000Z' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const results = reader.listSessions({ limit: Infinity })
    assert.strictEqual(results.length, 2)
    db.close()
  })

  test('listSessions with a finite limit still caps the row count', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'a', startTime: '2024-01-01T00:00:00.000Z' }),
      makeCard({ sessionId: 'b', startTime: '2024-02-01T00:00:00.000Z' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const results = reader.listSessions({ limit: 1 })
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].sessionId, 'b')
    db.close()
  })

  test('listSessions rounds a fractional limit down', async () => {
    const db = await openDb()
    await seedDb(db, [makeCard({ sessionId: 'a' }), makeCard({ sessionId: 'b' }), makeCard({ sessionId: 'c' })])
    const reader = new DatabaseReader(db, makeStorageUri())
    assert.strictEqual(reader.listSessions({ limit: 1.7 }).length, 1)
    db.close()
  })

  test('loadSessionTimeline returns entries in position order', async () => {
    const db = await openDb()
    await seedDb(db, [makeCard()])
    const reader = new DatabaseReader(db, makeStorageUri())
    const timeline = reader.loadSessionTimeline('sess-r1')
    assert.strictEqual(timeline.length, 2)
    assert.strictEqual(timeline[0].type, 'llm')
    assert.strictEqual(timeline[1].type, 'tool')
    db.close()
  })

  test('loadSessionTimeline populates editDetails correctly', async () => {
    const db = await openDb()
    await seedDb(db, [makeCard()])
    const reader = new DatabaseReader(db, makeStorageUri())
    const timeline = reader.loadSessionTimeline('sess-r1')
    const toolEntry = timeline.find(e => e.type === 'tool')
    assert.ok(toolEntry?.editDetails && toolEntry.editDetails.length === 1)
    assert.strictEqual(toolEntry!.editDetails![0].filePath, 'a.ts')
    db.close()
  })

  test('loadBlob returns null for missing files', async () => {
    const db = await openDb()
    const reader = new DatabaseReader(db, makeStorageUri())
    const result = await reader.loadBlob('nonexistent-span', 'response')
    assert.strictEqual(result, null)
    db.close()
  })

  test('reconstructed SessionSummaryCard round-trips correctly', async () => {
    const db = await openDb()
    const card = makeCard()
    await seedDb(db, [card])
    const reader = new DatabaseReader(db, makeStorageUri())
    const [row] = reader.listSessions()
    assert.strictEqual(row.sessionId, card.sessionId)
    assert.strictEqual(row.traceId, card.traceId)
    assert.strictEqual(row.source, card.source)
    assert.strictEqual(row.model, card.model)
    assert.strictEqual(row.inputTokens, card.inputTokens)
    assert.strictEqual(row.totalToolCalls, card.totalToolCalls)
    assert.deepStrictEqual(row.toolCounts, card.toolCounts)
    assert.deepStrictEqual(row.filesRead, card.filesRead)
    assert.strictEqual(row.outcome, card.outcome)
    db.close()
  })

  test('initiator survives the round trip through SQLite (agent, api, and unset)', async () => {
    const db = await openDb()
    await seedDb(db, [
      makeCard({ sessionId: 'init-agent', initiator: 'agent' }),
      makeCard({ sessionId: 'init-api', initiator: 'api' }),
      makeCard({ sessionId: 'init-user', initiator: 'user' }),
      makeCard({ sessionId: 'init-unset' }),
    ])
    const reader = new DatabaseReader(db, makeStorageUri())
    const bySessionId = new Map(reader.listSessions().map(s => [s.sessionId, s]))
    assert.strictEqual(bySessionId.get('init-agent')?.initiator, 'agent')
    assert.strictEqual(bySessionId.get('init-api')?.initiator, 'api')
    assert.strictEqual(bySessionId.get('init-user')?.initiator, 'user')
    assert.strictEqual(bySessionId.get('init-unset')?.initiator, undefined)
    db.close()
  })
})
