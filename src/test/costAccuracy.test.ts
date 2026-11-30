import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader } from '../logReader'
import { summarizeSpans } from '../spanSummarizer'
import { calcSessionCostUsd, calcTokenCostUsd, calcAggregateTokenCostUsd, isPricedCallEntry } from '../pricing'
import { copilotInclusiveInput } from '../summarizers/copilot'
import type { Span } from '../types'

// Cost and token accuracy across the agents' log and OTEL paths. Every record below is synthetic,
// in the shape the agent writes it; the numbers are chosen so each check has one right answer.

function writeJsonl(filePath: string, lines: Record<string, unknown>[]) {
  fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
}
const attr = (key: string, value: string | number) =>
  typeof value === 'number' ? { key, value: { intValue: value } } : { key, value: { stringValue: value } }
function span(o: Partial<Span> & { name: string; spanId: string }): Span {
  return {
    traceId: o.traceId ?? 'trace-1', spanId: o.spanId, parentSpanId: o.parentSpanId, name: o.name,
    startTime: o.startTime ?? '1700000000000000000', endTime: o.endTime ?? '1700000001000000000',
    attributes: o.attributes ?? [], status: o.status,
  }
}
const close = (a: number, b: number) => Math.abs(a - b) < 1e-12

suite('cost accuracy — calcSessionCostUsd', () => {
  test('a transcript\'s tool-calling responses (type "tool") are priced like any other call', () => {
    const session = {
      model: 'claude-sonnet-5', inputTokens: 3_000, cacheReadTokens: 0, cacheCreateTokens: 0, outputTokens: 300,
      timeline: [
        { type: 'user_input' },
        { type: 'tool', model: 'claude-sonnet-5', inputTokens: 1_000, outputTokens: 100 },
        { type: 'tool', model: 'claude-sonnet-5', inputTokens: 1_000, outputTokens: 100 },
        { type: 'llm',  model: 'claude-sonnet-5', inputTokens: 1_000, outputTokens: 100 },
      ],
    }
    assert.ok(close(calcSessionCostUsd(session), 3 * calcTokenCostUsd(1_000, 0, 0, 100, 'claude-sonnet-5')))
  })

  test('the part of the totals no call accounts for is priced at the session model\'s flat rates', () => {
    // One call carries 1,000 input / 100 output; the totals say 1,500 input (500 of it cache reads)
    // and 150 output. The 500 cache reads and 50 output have no call of their own.
    const session = {
      model: 'claude-sonnet-5', inputTokens: 1_500, cacheReadTokens: 500, cacheCreateTokens: 0, outputTokens: 150,
      timeline: [{ type: 'llm', inputTokens: 1_000, outputTokens: 100 }],
    }
    const expected = calcTokenCostUsd(1_000, 0, 0, 100, 'claude-sonnet-5') + calcAggregateTokenCostUsd(0, 500, 0, 50, 'claude-sonnet-5')
    assert.ok(close(calcSessionCostUsd(session), expected))
  })

  test('calls that cover the totals add nothing more, and calls above them never subtract', () => {
    const covered = {
      model: 'claude-sonnet-5', inputTokens: 1_000, cacheReadTokens: 0, cacheCreateTokens: 0, outputTokens: 100,
      timeline: [{ type: 'llm', inputTokens: 1_000, outputTokens: 100 }],
    }
    const perCall = calcTokenCostUsd(1_000, 0, 0, 100, 'claude-sonnet-5')
    assert.ok(close(calcSessionCostUsd(covered), perCall))
    assert.ok(close(calcSessionCostUsd({ ...covered, inputTokens: 10, outputTokens: 1 }), perCall))
  })

  test('without per-call tokens the whole session is priced flat, as before', () => {
    const session = { model: 'claude-sonnet-5', inputTokens: 2_000, cacheReadTokens: 1_000, cacheCreateTokens: 200, outputTokens: 50, timeline: [{ type: 'tool' }] }
    assert.ok(close(calcSessionCostUsd(session), calcAggregateTokenCostUsd(800, 1_000, 200, 50, 'claude-sonnet-5')))
  })

  test('isPricedCallEntry: any entry carrying call tokens, whatever its type', () => {
    assert.strictEqual(isPricedCallEntry({ type: 'tool', inputTokens: 5 }), true)
    assert.strictEqual(isPricedCallEntry({ type: 'llm', cacheReadTokens: 5 }), true)
    assert.strictEqual(isPricedCallEntry({ type: 'llm' }), false)
    assert.strictEqual(isPricedCallEntry({ type: 'user_input' }), false)
  })
})

suite('cost accuracy — Claude Code transcripts', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-cost-claude-')) })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  test('a turn of tool calls costs every call it made, streaming snapshots counted once', () => {
    const file = path.join(tmp, '0f0e0d0c-0000-4000-8000-000000000001.jsonl')
    const base = { sessionId: '0f0e0d0c-0000-4000-8000-000000000001', cwd: '/work/repo', promptId: 'p-1' }
    const assistant = (uuid: string, id: string, ts: string, usage: Record<string, number>, content: unknown[]) =>
      ({ ...base, type: 'assistant', uuid, requestId: `req-${id}`, timestamp: ts, message: { id, model: 'claude-sonnet-5', usage, content } })
    const u1 = { input_tokens: 2, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 10_000, output_tokens: 180 }
    const u2 = { input_tokens: 2, cache_read_input_tokens: 19_000, cache_creation_input_tokens: 2_700, output_tokens: 150 }
    const u3 = { input_tokens: 2, cache_read_input_tokens: 21_700, cache_creation_input_tokens: 170, output_tokens: 50 }
    writeJsonl(file, [
      { ...base, type: 'user', uuid: 'u-1', timestamp: '2026-11-01T10:00:00.000Z', message: { role: 'user', content: 'list the files and read the readme' } },
      // A streamed response is written twice under one message id: an early output count, then the final one.
      assistant('a-1a', 'msg_1', '2026-11-01T10:00:01.000Z', { ...u1, output_tokens: 6 }, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]),
      assistant('a-1b', 'msg_1', '2026-11-01T10:00:02.000Z', u1, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]),
      { ...base, type: 'user', uuid: 'r-1', timestamp: '2026-11-01T10:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'README.md' }] } },
      assistant('a-2', 'msg_2', '2026-11-01T10:00:04.000Z', u2, [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/work/repo/README.md' } }]),
      { ...base, type: 'user', uuid: 'r-2', timestamp: '2026-11-01T10:00:05.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: '# Repo' }] } },
      assistant('a-3', 'msg_3', '2026-11-01T10:00:06.000Z', u3, [{ type: 'text', text: 'One file: README.md.' }]),
    ])
    const results = new LogReader().parseFile(file, 'claude')
    assert.strictEqual(results.length, 1)
    const card = results[0].card
    const price = (u: Record<string, number>) => calcTokenCostUsd(u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens, 'claude-sonnet-5')
    const expected = price(u1) + price(u2) + price(u3)
    assert.strictEqual(card.outputTokens, 180 + 150 + 50, 'the final snapshot of each response, once')
    assert.strictEqual(card.totalToolCalls, 3, 'tool_use blocks as written (the streamed one twice)')
    assert.ok(close(calcSessionCostUsd(card), expected), `cost ${calcSessionCostUsd(card)} should be ${expected}`)
    // The aggregate price of the card's own totals is the same number: per-call and totals agree.
    const raw = card.inputTokens - card.cacheReadTokens - (card.cacheCreateTokens ?? 0)
    assert.ok(close(calcAggregateTokenCostUsd(raw, card.cacheReadTokens, card.cacheCreateTokens ?? 0, card.outputTokens, 'claude-sonnet-5'), expected))
  })
})

suite('cost accuracy — Codex rollouts', () => {
  let tmp: string
  setup(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-cost-codex-')) })
  teardown(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  const T = (s: number) => new Date(Date.parse('2026-11-01T10:00:00.000Z') + s * 1000).toISOString()
  const usage = (input: number, cached: number, write: number, output: number) =>
    ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output })
  const tokenCount = (s: number, last: Record<string, number>, total: Record<string, number>) =>
    ({ timestamp: T(s), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: last, total_token_usage: total } } })

  function rollout(): string {
    const file = path.join(tmp, 'rollout-2026-11-01T10-00-00-019a0000-0000-7000-8000-000000000001.jsonl')
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const a = 1\n+const a = 2\n*** End Patch'
    const heredoc = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: src/b.ts\n+export const b = 1\n*** End Patch\nPATCH"
    const first = usage(10_000, 8_000, 0, 200)
    const second = usage(12_000, 9_000, 1_000, 300)
    writeJsonl(file, [
      { timestamp: T(0), type: 'session_meta', payload: { id: '019a0000-0000-7000-8000-000000000001', cwd: '/work/repo', cli_version: '0.172.0' } },
      { timestamp: T(0), type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } },
      { timestamp: T(0), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/work/repo', turn_id: 'turn-1' } },
      { timestamp: T(0), type: 'event_msg', payload: { type: 'user_message', message: 'bump a and add b' } },
      { timestamp: T(1), type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: patch } },
      { timestamp: T(1), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c1', output: 'Done' } },
      tokenCount(2, first, first),
      // The same token_count written a second time: one model call, not two.
      tokenCount(2, first, first),
      { timestamp: T(3), type: 'response_item', payload: { type: 'function_call', call_id: 'c2', name: 'exec_command', arguments: JSON.stringify({ cmd: heredoc }) } },
      { timestamp: T(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Done' } },
      { timestamp: T(3), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
      tokenCount(4, second, usage(22_000, 17_000, 1_000, 500)),
    ])
    return file
  }

  test('tool calls are counted from the rollout, and apply_patch files (direct or in a heredoc) are changed files', () => {
    const [result] = new LogReader().parseFile(rollout(), 'codex')
    assert.strictEqual(result.card.totalToolCalls, 2)
    assert.deepStrictEqual(result.card.toolCounts, { apply_patch: 1, exec_command: 1 })
    assert.deepStrictEqual([...result.card.filesChanged].sort(), ['src/a.ts', 'src/b.ts'])
  })

  test('a repeated token_count is one model call', () => {
    const [result] = new LogReader().parseFile(rollout(), 'codex')
    assert.strictEqual(result.card.turns, 2)
  })

  test('cache writes come out of input and are priced as cache writes', () => {
    const [result] = new LogReader().parseFile(rollout(), 'codex')
    const card = result.card
    assert.strictEqual(card.inputTokens, 22_000, 'input stays the inclusive total')
    assert.strictEqual(card.cacheReadTokens, 17_000)
    assert.strictEqual(card.cacheCreateTokens, 1_000)
    assert.ok(close(calcSessionCostUsd(card), calcAggregateTokenCostUsd(4_000, 17_000, 1_000, 500, 'gpt-6-astra')))
  })
})

suite('cost accuracy — Codex OTEL', () => {
  test('input_token_count already includes the cached input and the cache writes', () => {
    const spans = [
      span({ traceId: 't-prompt', spanId: 'p', name: 'codex.user_prompt', attributes: [attr('conversation.id', 'thread-cost-1'), attr('prompt', 'count once')] }),
      span({ traceId: 't-sse', spanId: 's', name: 'codex.sse_event', attributes: [
        attr('conversation.id', 'thread-cost-1'), attr('event.kind', 'response.completed'), attr('model', 'gpt-6-astra'),
        attr('input_token_count', 100_000), attr('cached_token_count', 80_000), attr('cache_write_token_count', 5_000), attr('output_token_count', 1_000),
      ] }),
    ]
    const card = summarizeSpans(spans).sessions.find(s => s.source === 'codex')
    assert.ok(card)
    assert.strictEqual(card.inputTokens, 100_000)
    assert.strictEqual(card.cacheReadTokens, 80_000)
    assert.strictEqual(card.cacheCreateTokens, 5_000)
    const entry = card.timeline.find(e => e.type === 'llm')
    assert.strictEqual(entry?.inputTokens, 100_000, 'never input + cached again')
    const expected = calcTokenCostUsd(15_000, 80_000, 5_000, 1_000, 'gpt-6-astra')
    assert.ok(close(calcSessionCostUsd(card), expected), `cost ${calcSessionCostUsd(card)} should be ${expected}`)
  })

  test('the turn rollup\'s and handle_responses\' cache-write names are read too', () => {
    for (const [name, key] of [['session_task.turn', 'codex.turn.token_usage.cache_write_input_tokens'], ['handle_responses', 'gen_ai.usage.cache_write.input_tokens']]) {
      const spans = [
        span({ traceId: 't-p', spanId: 'p', name: 'codex.user_prompt', attributes: [attr('conversation.id', 'thread-cost-2'), attr('prompt', 'x')] }),
        span({ traceId: 't-p', spanId: 'r', parentSpanId: 'p', name, attributes: [
          attr('thread.id', 'thread-cost-2'), attr('turn.id', 'turn-cost-2'), attr('gen_ai.request.model', 'gpt-6-astra'),
          attr(name === 'handle_responses' ? 'gen_ai.usage.input_tokens' : 'codex.turn.token_usage.input_tokens', 1_000),
          attr(name === 'handle_responses' ? 'gen_ai.usage.output_tokens' : 'codex.turn.token_usage.output_tokens', 10),
          attr(key, 400),
        ] }),
      ]
      const card = summarizeSpans(spans).sessions.find(s => s.source === 'codex')
      assert.strictEqual(card?.cacheCreateTokens, 400, name)
    }
  })
})

suite('cost accuracy — Copilot OTEL', () => {
  test('a Claude model\'s input already includes its cache reads and writes (not added again)', () => {
    const usageAttrs = [
      attr('gen_ai.request.model', 'claude-sonnet-5'),
      attr('gen_ai.usage.input_tokens', 10_000), attr('gen_ai.usage.cache_read.input_tokens', 8_000),
      attr('gen_ai.usage.cache_creation.input_tokens', 1_500), attr('gen_ai.usage.output_tokens', 200),
    ]
    const spans = [
      span({ spanId: 'agent', name: 'invoke_agent', endTime: '1700000010000000000', attributes: [attr('copilot_chat.user_request', 'explain this'), ...usageAttrs] }),
      span({ spanId: 'chat', parentSpanId: 'agent', name: 'chat claude-sonnet-5', attributes: usageAttrs }),
    ]
    const card = summarizeSpans(spans).sessions.find(s => s.source === 'copilot')
    assert.ok(card)
    assert.strictEqual(card.inputTokens, 10_000)
    assert.strictEqual(card.timeline.find(e => e.type === 'llm')?.inputTokens, 10_000)
    assert.ok(close(calcSessionCostUsd(card), calcTokenCostUsd(500, 8_000, 1_500, 200, 'claude-sonnet-5')))
  })

  test('copilotInclusiveInput: inclusive unless the input is smaller than its own cache counts', () => {
    assert.strictEqual(copilotInclusiveInput(1_500, 1_200, 300), 1_500)
    assert.strictEqual(copilotInclusiveInput(2, 9_000, 1_000), 10_002)
    assert.strictEqual(copilotInclusiveInput(700, 0, 0), 700)
  })
})
