import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { openDatabaseWith } from '../../database/db'
import { DatabaseWriter } from '../../database/writer'
import { DatabaseReader } from '../../database/reader'
import type { SessionSummaryCard } from '../../summarizers/summarizerTypes'

function card(over: Partial<SessionSummaryCard>): SessionSummaryCard {
  return {
    sessionId: 'k1', traceId: 'k1', source: 'claude_code', dataSource: 'log', workspace: '/w', userRequest: 'fix it', model: 'claude-sonnet-4-5',
    turns: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreateTokens: 0, cacheHitRate: 0, durationMs: 10,
    startTime: '2026-12-01T00:00:00.000Z', filesRead: [], filesSearched: [], filesChanged: [], filesWritten: [], filesChangedNote: undefined,
    toolCounts: {}, totalToolCalls: 0, totalLlmCalls: 1, errors: 0, outcome: 'text_response', backgroundSpans: [], loopSignals: [],
    timeline: [{ type: 'llm', spanId: 'a', label: 'Response', durationMs: 1, isError: false, timestamp: '', responseText: 'the reply text' }],
    ...over,
  } as SessionSummaryCard
}

suite('conversation_text: written beside the timeline in a real store', () => {
  test('a log card then an OTEL card for the same key, across a save', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-ctfk-'))
    const logs: string[] = []
    const sqlJsDir = path.dirname(require.resolve('sql.js'))
    const initSqlJs = require('sql.js') as (cfg: { locateFile: (f: string) => string }) => Promise<unknown>
    const SQL = await initSqlJs({ locateFile: (f: string) => path.join(sqlJsDir, f) })
    const tdb = openDatabaseWith(SQL as Parameters<typeof openDatabaseWith>[0], dir, m => logs.push(m))
    const uri = require('vscode').Uri.file(dir)
    const w = new DatabaseWriter(tdb.raw, uri, m => logs.push(m))
    w.importCards([card({})])
    w.enqueue(card({ turns: 1 }), '/w')
    await w.drain()
    tdb.save()
    w.enqueue(card({ dataSource: 'otel', turns: 2, totalLlmCalls: 2, timeline: [
      { type: 'tool', spanId: 'b', label: 'Write', durationMs: 1, isError: false, timestamp: '', toolInput: '{"file_path":"/w/a.ts"}',
        editDetails: [{ filePath: '/w/a.ts', toolName: 'Write' }] },
      { type: 'llm', spanId: 'c', label: 'Response', durationMs: 1, isError: false, timestamp: '', responseText: 'otel reply' },
    ] } as Partial<SessionSummaryCard>), '/w')
    await w.drain()
    assert.deepStrictEqual(logs.filter(l => /error/i.test(l)), [])
    assert.deepStrictEqual(tdb.raw.exec(`SELECT t.span_id FROM edit_details e JOIN timeline_entries t ON t.id = e.timeline_entry_id`)[0].values, [['b']],
      'the edit row points at its own timeline row')
    const reader = new DatabaseReader(tdb.raw, uri)
    assert.deepStrictEqual(reader.searchConversationText('otel reply').map(m => m.sessionId), ['k1'])
    assert.deepStrictEqual(reader.searchConversationText('the reply text'), [], 'the log card\'s text went with its row')

    // The session's text goes with it.
    tdb.raw.run("DELETE FROM sessions WHERE session_id = 'k1'")
    assert.strictEqual(Number(tdb.raw.exec('SELECT COUNT(*) FROM conversation_text')[0].values[0][0]), 0)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
