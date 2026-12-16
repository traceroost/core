import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader } from '../logReader'
import {
  CaptureLedger, CaptureTracker, applyCaptureGaps, claudeTurnGaps, claudeWritesStopReason, codexTurnGaps, copilotEventGaps,
  openCodeTurnGaps, readCaptureGaps, type CaptureGap,
} from '../captureGaps'

// Synthetic logs in each agent's on-disk shape (no real user data).

type Row = Record<string, unknown>
const T = (s: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + s * 1000).toISOString()

const prompt = (s: number, text: string): Row => ({ type: 'user', timestamp: T(s), cwd: '/work', message: { role: 'user', content: text } })
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const reply = (s: number, id: string, content: Row[], stop: string | null, withUsage = true): Row => ({
  type: 'assistant', timestamp: T(s), uuid: `u-${id}-${s}`,
  message: { id, model: 'claude-sonnet-5', content, stop_reason: stop, ...(withUsage ? { usage } : {}) },
})
const toolUse = (id: string): Row => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } })
const toolResult = (s: number, id: string): Row => ({ type: 'user', timestamp: T(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })

function claude(rows: Array<Row | string>, writesStopReason = true): CaptureGap[] {
  const lines = rows.map(r => typeof r === 'string' ? r : JSON.stringify(r))
  const parsed = lines.map(l => { try { return JSON.parse(l) as unknown } catch { return undefined } })
  return claudeTurnGaps(lines, parsed, writesStopReason)
}

suite('captureGaps: partial capture per agent', () => {
  suite('Claude Code', () => {
    test('a whole turn has no gaps', () => {
      assert.deepStrictEqual(claude([
        prompt(0, 'list files'),
        reply(1, 'm1', [toolUse('t1')], 'tool_use'),
        toolResult(2, 't1'),
        reply(3, 'm2', [{ type: 'text', text: 'done' }], 'end_turn'),
      ]), [])
    })

    test('a tool call with no result is an unfinished step (the agent stopped mid-tool)', () => {
      assert.deepStrictEqual(claude([prompt(0, 'run tests'), reply(1, 'm1', [toolUse('t1')], 'tool_use')]),
        [{ code: 'unfinished_steps', count: 1 }])
    })

    test('a reply whose last line has no stop reason was cut off', () => {
      // Two lines of one reply: only the last one decides.
      assert.deepStrictEqual(claude([
        prompt(0, 'explain'),
        reply(1, 'm1', [{ type: 'thinking', thinking: '' }], null),
        reply(2, 'm1', [{ type: 'text', text: 'partial' }], null),
      ]), [{ code: 'unfinished_steps', count: 1 }])
      assert.deepStrictEqual(claude([
        prompt(0, 'explain'),
        reply(1, 'm1', [{ type: 'thinking', thinking: '' }], null),
        reply(2, 'm1', [{ type: 'text', text: 'all of it' }], 'end_turn'),
      ]), [])
    })

    test('a missing stop reason is not judged where the transcript never records one', () => {
      assert.deepStrictEqual(claude([prompt(0, 'explain'), reply(1, 'm1', [{ type: 'text', text: 'x' }], null)], false), [])
      assert.strictEqual(claudeWritesStopReason([reply(1, 'm1', [], null)]), false)
      assert.strictEqual(claudeWritesStopReason([reply(1, 'm1', [], 'end_turn')]), true)
    })

    test('a line cut off mid-write is unreadable', () => {
      const whole = JSON.stringify(reply(1, 'm1', [{ type: 'text', text: 'done' }], 'end_turn'))
      assert.deepStrictEqual(claude([prompt(0, 'hi'), whole, whole.slice(0, 40), '']),
        [{ code: 'unreadable_lines', count: 1 }])
    })

    test('a reply with no usage on any line is missing usage; Claude Code\'s own error lines are not replies', () => {
      assert.deepStrictEqual(claude([prompt(0, 'hi'), reply(1, 'm1', [{ type: 'text', text: 'x' }], 'end_turn', false)]),
        [{ code: 'missing_usage', count: 1 }])
      const synthetic = { type: 'assistant', timestamp: T(1), message: { id: 's', model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }], stop_reason: null } }
      assert.deepStrictEqual(claude([prompt(0, 'hi'), synthetic]), [])
    })

    test('the reader puts the gaps on the turn they happened in', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-capture-'))
      try {
        const file = path.join(dir, 'sess-gaps.jsonl')
        const rows = [
          prompt(0, 'first'), reply(1, 'm1', [{ type: 'text', text: 'done' }], 'end_turn'),
          prompt(60, 'second'), reply(61, 'm2', [toolUse('t9')], 'tool_use'),
        ]
        fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
        const cards = new LogReader().parseFile(file, 'claude').map(r => r.card)
        assert.strictEqual(cards.length, 2)
        assert.strictEqual(cards[0].captureGaps, undefined)
        assert.deepStrictEqual(cards[1].captureGaps, [{ code: 'unfinished_steps', count: 1 }])
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  suite('Codex', () => {
    const ev = (type: string, extra: Row = {}): string => JSON.stringify({ timestamp: T(0), type: 'event_msg', payload: { type, ...extra } })
    const item = (type: string, callId: string): string => JSON.stringify({ timestamp: T(0), type: 'response_item', payload: { type, call_id: callId } })
    const tokens = ev('token_count', { info: { total_token_usage: { input_tokens: 1, output_tokens: 1 } } })

    test('a completed turn with paired calls and token counts has no gaps', () => {
      assert.deepStrictEqual(codexTurnGaps([ev('task_started'), item('function_call', 'c1'), item('function_call_output', 'c1'), tokens, ev('task_complete')]), [])
    })

    test('a turn with no end and a call with no output are unfinished', () => {
      assert.deepStrictEqual(codexTurnGaps([ev('task_started'), item('custom_tool_call', 'c1'), tokens]),
        [{ code: 'unfinished_steps', count: 2 }])
    })

    test('turn_aborted is a recorded interruption, not a gap', () => {
      assert.deepStrictEqual(codexTurnGaps([ev('task_started'), tokens, ev('turn_aborted')]), [])
    })

    test('a completed turn with no token count is missing usage', () => {
      assert.deepStrictEqual(codexTurnGaps([ev('task_started'), ev('task_complete')]), [{ code: 'missing_usage', count: 1 }])
    })
  })

  suite('Copilot CLI', () => {
    test('turn and tool starts pair with their ends by id', () => {
      const ledger = new CaptureLedger()
      const t = new CaptureTracker()
      copilotEventGaps(ledger, t, 'assistant.turn_start', { turnId: '0' })
      copilotEventGaps(ledger, t, 'tool.execution_start', { toolCallId: 'a', turnId: '0' })
      copilotEventGaps(ledger, t, 'tool.execution_complete', { toolCallId: 'a' })
      copilotEventGaps(ledger, t, 'tool.execution_start', { toolCallId: 'b', turnId: '0' })
      assert.deepStrictEqual(t.gaps(), [{ code: 'unfinished_steps', count: 2 }])
      copilotEventGaps(ledger, t, 'tool.execution_complete', { toolCallId: 'b' })
      copilotEventGaps(ledger, t, 'assistant.turn_end', { turnId: '0' })
      assert.deepStrictEqual(t.gaps(), [])
    })

    test('a turn whose end is logged after a queued prompt opened the next trace still closes', () => {
      // As Copilot CLI logged it: prompt, turn_start, a second prompt queued, then turn_end.
      const ledger = new CaptureLedger()
      const first = new CaptureTracker(), second = new CaptureTracker()
      copilotEventGaps(ledger, first, 'assistant.turn_start', { turnId: '0' })
      copilotEventGaps(ledger, second, 'assistant.turn_end', { turnId: '0' })
      assert.deepStrictEqual(first.gaps(), [])
      assert.deepStrictEqual(second.gaps(), [])
    })
  })

  suite('OpenCode', () => {
    const msg = (role: string, completed: number, hasTokens: boolean, statuses: Array<string | null> = []) =>
      ({ role, completed, hasTokens, tools: statuses.map(status => ({ status })) })

    test('an assistant message never completed, or a tool still running, is unfinished', () => {
      assert.deepStrictEqual(openCodeTurnGaps([msg('user', 0, false), msg('assistant', 0, true, ['completed', 'running'])]),
        [{ code: 'unfinished_steps', count: 2 }])
    })

    test('a message without tokens counts only when others in the turn have them', () => {
      assert.deepStrictEqual(openCodeTurnGaps([msg('assistant', 5, true), msg('assistant', 6, false)]), [{ code: 'missing_usage', count: 1 }])
      // An older database that records only session totals: no message has tokens. Not damage.
      assert.deepStrictEqual(openCodeTurnGaps([msg('assistant', 5, false), msg('assistant', 6, false)]), [])
    })
  })

  suite('storage', () => {
    test('applyCaptureGaps clears gaps once a trace reads whole', () => {
      const card: { captureGaps?: CaptureGap[] } = {}
      applyCaptureGaps(card, [{ code: 'unfinished_steps', count: 1 }])
      assert.ok(card.captureGaps)
      applyCaptureGaps(card, [])
      assert.ok(!('captureGaps' in card))
    })

    test('readCaptureGaps keeps known codes and drops anything else', () => {
      assert.deepStrictEqual(readCaptureGaps('[{"code":"unreadable_lines","count":2},{"code":"bogus","count":1},{"code":"missing_usage","count":0}]'),
        [{ code: 'unreadable_lines', count: 2 }])
      assert.strictEqual(readCaptureGaps(null), undefined)
      assert.strictEqual(readCaptureGaps('not json'), undefined)
    })
  })
})
