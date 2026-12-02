import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader, cursorPromptTimeMs } from '../logReader'
import { derivedTraceKey } from '../traceIdentity'

function writeJsonl(filePath: string, lines: Record<string, unknown>[]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
}

// Fixture shape confirmed against real output from cursor-agent 2026.09.18-9a7762b
// (`cursor-agent --print --output-format json "..."`, inspecting the resulting
// ~/.cursor/projects/<workspace>/agent-transcripts/<uuid>/<uuid>.jsonl) — see
// ARCHITECTURE.md §4 "Cursor CLI — transcript log" for the format. Re-verified 2026-09-19
// against a real `--resume`d two-turn session (see the "counts real turns" test below for what
// that confirmed about `turn_ended`'s actual semantics).

suite('LogReader — Cursor CLI (cursor-agent)', () => {
  let tmpDir: string

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-cursor-log-'))
  })

  teardown(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  test('parses a plain text-only turn', () => {
    const sessionId = '8eaaa48b-186e-4b0f-833c-f8a9f3495f59'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<timestamp>Friday, Sep 18, 2026, 7:05 PM (UTC-7)</timestamp>\n<user_query>\nsay hello, nothing else\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'Hello.' }] } },
      { type: 'turn_ended', status: 'success' },
    ])

    const reader = new LogReader()
    const results = reader.parseFile(filePath, 'cursor')
    assert.strictEqual(results.length, 1)
    const card = results[0].card

    // No turn id, record id or timestamp exists in this format: the key is derived from the
    // session id plus the turn's position among the file's prompts.
    assert.strictEqual(card.sessionId, derivedTraceKey('cursor', sessionId, '#0'))
    assert.strictEqual(card.conversationId, sessionId)
    assert.strictEqual(card.derived, true)
    assert.strictEqual(card.source, 'cursor')
    assert.strictEqual(card.userRequest, 'say hello, nothing else')
    assert.strictEqual(card.outcome, 'text_response')
    assert.strictEqual(card.totalToolCalls, 0)
    assert.strictEqual(card.errors, 0)
    // Honest gaps, not fabricated: no token/usage data exists anywhere in this format.
    assert.strictEqual(card.inputTokens, 0)
    assert.strictEqual(card.outputTokens, 0)
    // No model name exists in this format either — placeholder mirrors the existing
    // fallback convention (`model || 'claude'` / `'codex'` / `'copilot'` elsewhere).
    assert.strictEqual(card.model, 'cursor-agent')
    // Workspace isn't recoverable from this file (no cwd field) — left blank, same as
    // the documented Copilot CLI precedent, rather than guessed from the sanitized dirname.
    assert.strictEqual(results[0].workspace, '')
  })

  test('records a tool_use block as a tool timeline entry and counts it', () => {
    const sessionId = 'a7f442cb-8a4f-45ed-9ff4-1b6f4c8e1109'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nRead package.json\n</user_query>' }] } },
      {
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: "I'll read it." },
            { type: 'tool_use', name: 'Read', input: { path: '/workspace/package.json' } },
          ],
        },
      },
      { role: 'assistant', message: { content: [{ type: 'text', text: '`traceroost`' }] } },
      { type: 'turn_ended', status: 'success' },
    ])

    const reader = new LogReader()
    const card = reader.parseFile(filePath, 'cursor')[0].card

    assert.strictEqual(card.totalToolCalls, 1)
    assert.strictEqual(card.toolCounts['Read'], 1)
    assert.strictEqual(card.outcome, 'tool_calls')
    assert.deepStrictEqual(card.filesRead, ['/workspace/package.json'])

    const toolEntry = card.timeline.find(e => e.type === 'tool')
    assert.ok(toolEntry, 'expected a tool timeline entry')
    assert.strictEqual(toolEntry!.label, 'Tool calls')
  })

  test('a non-success turn_ended status counts as an error', () => {
    const sessionId = '72fb10c3-da00-43bc-974c-279a202a2e62'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\ndo something\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'failed' }] } },
      { type: 'turn_ended', status: 'error' },
    ])

    const reader = new LogReader()
    const card = reader.parseFile(filePath, 'cursor')[0].card
    assert.strictEqual(card.errors, 1)
  })

  test('counts real turns via user-role lines, not turn_ended lines — a resumed session only ever keeps one turn_ended', () => {
    // Real shape confirmed by resuming an actual cursor-agent session on 2026-09-19
    // (`cursor-agent --print --resume <chatId> ...` after an initial turn): the file's *previous*
    // turn_ended line is gone by the time the second turn lands, replaced by exactly one new
    // turn_ended at the new end of file — so a two-turn session has two `user` lines but only
    // ever one `turn_ended` line on disk.
    const sessionId = 'e4444444-4444-4444-4444-444444444444'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nfirst\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'first done' }] } },
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nsecond\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'second done' }] } },
      { type: 'turn_ended', status: 'success' },
    ])

    const reader = new LogReader()
    const cards = reader.parseFile(filePath, 'cursor').map(r => r.card)
    assert.strictEqual(cards.length, 2, 'two real turns → two traces, even though only one turn_ended line exists')
    assert.deepStrictEqual(cards.map(c => c.userRequest), ['first', 'second'])
    assert.deepStrictEqual(cards.map(c => c.sessionId), [derivedTraceKey('cursor', sessionId, '#0'), derivedTraceKey('cursor', sessionId, '#1')])
  })

  test('the surviving turn_ended status is the last turn\'s, not an earlier one\'s', () => {
    const sessionId = 'f5555555-5555-4555-8555-555555555555'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nfirst\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nsecond\n</user_query>' }] } },
      { type: 'turn_ended', status: 'error' },
    ])
    const cards = new LogReader().parseFile(filePath, 'cursor').map(r => r.card)
    assert.deepStrictEqual(cards.map(c => c.errors), [0, 1])
  })

  test('a Write tool_use block is tracked as both changed and written', () => {
    const sessionId = 'b1111111-1111-1111-1111-111111111111'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\ncreate a file\n</user_query>' }] } },
      {
        role: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Write', input: { path: '/workspace/new.ts' } }] },
      },
      { type: 'turn_ended', status: 'success' },
    ])

    const reader = new LogReader()
    const card = reader.parseFile(filePath, 'cursor')[0].card
    assert.deepStrictEqual(card.filesChanged, ['/workspace/new.ts'])
    assert.deepStrictEqual(card.filesWritten, ['/workspace/new.ts'])
  })

  test('returns no results for an unchanged file on a second parse (fileState dedup)', () => {
    const sessionId = 'c2222222-2222-2222-2222-222222222222'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nhi\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
      { type: 'turn_ended', status: 'success' },
    ])

    const reader = new LogReader()
    assert.strictEqual(reader.parseFile(filePath, 'cursor').length, 1)
    assert.strictEqual(reader.parseFile(filePath, 'cursor').length, 0)
  })

  test('cursorPromptTimeMs reads the prompt stamp: local minute and UTC offset (with minutes, or none)', () => {
    const stamp = (s: string) => cursorPromptTimeMs(`<timestamp>${s}</timestamp>\n<user_query>x</user_query>`)
    assert.strictEqual(stamp('Friday, Sep 18, 2026, 7:06 PM (UTC-7)'), Date.parse('2026-09-19T02:06:00Z'))
    assert.strictEqual(stamp('Thursday, Jan 1, 2026, 12:05 AM (UTC)'), Date.parse('2026-01-01T00:05:00Z'))
    assert.strictEqual(stamp('Monday, Mar 2, 2026, 12:30 PM (UTC+5:30)'), Date.parse('2026-03-02T07:00:00Z'))
    assert.strictEqual(stamp('Tuesday, Sept 1, 2026, 9:00 AM (UTC+10)'), Date.parse('2026-08-31T23:00:00Z'))
    assert.strictEqual(cursorPromptTimeMs('no stamp here'), undefined)
    assert.strictEqual(stamp('Friday, Foo 18, 2026, 7:06 PM (UTC-7)'), undefined)
  })

  test('each turn starts at its prompt\'s stamp and ends where the next starts; a turn without one keeps the previous start', () => {
    const filePath = path.join(tmpDir, 'e4444444-4444-4444-4444-444444444444.jsonl')
    const prompt = (stamp: string | null, q: string) => ({ role: 'user', message: { content: [{ type: 'text', text: `${stamp ? `<timestamp>${stamp}</timestamp>\n` : ''}<user_query>\n${q}\n</user_query>` }] } })
    writeJsonl(filePath, [
      prompt('Friday, Sep 18, 2026, 7:05 PM (UTC-7)', 'first'),
      { role: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
      prompt('Friday, Sep 18, 2026, 7:40 PM (UTC-7)', 'second'),
      { role: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
      prompt(null, 'third'),
      { role: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
    ])
    // The file was last written at 7:52 PM local.
    const mtime = Date.parse('2026-09-19T02:52:00Z') / 1000
    fs.utimesSync(filePath, mtime, mtime)
    const cards = new LogReader().parseFile(filePath, 'cursor').map(r => r.card)
    assert.deepStrictEqual(cards.map(c => c.startTime), ['2026-09-19T02:05:00.000Z', '2026-09-19T02:40:00.000Z', '2026-09-19T02:40:00.000Z'])
    assert.deepStrictEqual(cards.map(c => c.durationMs), [35 * 60_000, 0, 12 * 60_000])
  })

  test('returns [] for a file with no recognizable user/assistant/turn_ended lines', () => {
    const sessionId = 'd3333333-3333-3333-3333-333333333333'
    const filePath = path.join(tmpDir, `${sessionId}.jsonl`)
    writeJsonl(filePath, [{ some: 'unrelated', shape: true }])

    const reader = new LogReader()
    assert.strictEqual(reader.parseFile(filePath, 'cursor').length, 0)
  })
})
