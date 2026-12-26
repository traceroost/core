import * as assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { parseGeminiSession, geminiWorkspace, geminiProjectHash } from '../agentLogs/geminiCli'
import { parseClineTask, clineModels } from '../agentLogs/cline'

const FIX = path.resolve(__dirname, '../../../src/test/fixtures/agents')

function geminiFixture(): Record<string, unknown> {
  const chats = path.join(FIX, 'gemini/synthetic/files/.gemini/tmp')
  const hash = fs.readdirSync(chats)[0]
  const dir = path.join(chats, hash, 'chats')
  return JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')) as Record<string, unknown>
}

suite('agentLogs: Gemini CLI sessions', () => {
  test('one turn per prompt, with tokens split into fresh input, cache reads and output (thinking included)', () => {
    const s = parseGeminiSession(geminiFixture(), 'x')!
    assert.strictEqual(s.turns.length, 2)
    const [first, second] = s.turns
    assert.strictEqual(first.userRequest, 'Why does the retry test fail?')
    assert.strictEqual(first.input, (12000 - 8000) + (13000 - 12000))
    assert.strictEqual(first.cacheRead, 8000 + 12000)
    assert.strictEqual(first.output, 300 + 200 + 400 + 100)
    assert.strictEqual(first.llmCalls, 2)
    assert.strictEqual(first.model, 'gemini-2.5-pro')
    assert.deepStrictEqual(first.toolCounts, { read_file: 1, replace: 1 })
    assert.deepStrictEqual([...first.filesChanged], ['/work/repo/src/retry.test.ts'])
    assert.strictEqual(second.errors, 1, 'the error message after the last reply counts against that turn')
    assert.strictEqual(second.endMs, Date.parse('2026-12-20T10:04:00.000Z'))
  })

  test('the workspace is the folder above a touched path whose hash is the project hash', () => {
    const s = parseGeminiSession(geminiFixture(), 'x')!
    assert.strictEqual(geminiWorkspace(s.projectHash, s.paths), '/work/repo')
    assert.strictEqual(geminiWorkspace(geminiProjectHash('/elsewhere'), s.paths), '')
    assert.strictEqual(geminiWorkspace('not-a-hash', s.paths), '')
  })

  test('content given as parts reads as text, and a file without messages is skipped', () => {
    const s = parseGeminiSession({ messages: [{ type: 'user', content: [{ text: 'hello ' }, { text: 'there' }], timestamp: '2026-12-20T10:00:00Z' }] }, 'id')!
    assert.strictEqual(s.turns[0].userRequest, 'hello there')
    assert.strictEqual(parseGeminiSession({}, 'id'), null)
  })
})

suite('agentLogs: Cline tasks', () => {
  const base = path.join(FIX, 'cline/synthetic/files/cline/tasks/1766700000000')
  const messages = JSON.parse(fs.readFileSync(path.join(base, 'ui_messages.json'), 'utf8')) as unknown[]
  const metadata = JSON.parse(fs.readFileSync(path.join(base, 'task_metadata.json'), 'utf8')) as Record<string, unknown>

  test('one turn per prompt, the working directory from the first request, paths made absolute', () => {
    const t = parseClineTask(messages, '1766700000000', clineModels(metadata))!
    assert.strictEqual(t.workspace, '/work/repo')
    assert.strictEqual(t.turns.length, 2)
    const [first, second] = t.turns
    assert.strictEqual(first.userRequest, 'Add a health check endpoint')
    assert.strictEqual(first.input, 4 + 6 + 3)
    assert.strictEqual(first.cacheCreate, 9000 + 1200 + 400)
    assert.strictEqual(first.cacheRead, 9000 + 10200)
    assert.strictEqual(first.output, 180 + 250 + 90)
    assert.strictEqual(first.model, 'claude-sonnet-4-5')
    assert.deepStrictEqual(first.toolCounts, { readFile: 1, editedExistingFile: 1 })
    assert.deepStrictEqual([...first.filesRead], ['/work/repo/src/server.ts'])
    assert.deepStrictEqual(second.toolCounts, { newFileCreated: 1, execute_command: 1 })
    assert.deepStrictEqual([...second.filesWritten], ['/work/repo/src/health.test.ts'])
  })

  test('a partial message is skipped, and a task without metadata has no model', () => {
    const t = parseClineTask([{ ts: 1, type: 'say', say: 'task', text: 'hi' }, { ts: 2, type: 'say', say: 'api_req_started', partial: true, text: '{"tokensIn":5}' }], 'id')!
    assert.strictEqual(t.turns[0].input, 0)
    assert.strictEqual(t.turns[0].model, '')
    assert.strictEqual(parseClineTask({}, 'id'), null)
  })
})
