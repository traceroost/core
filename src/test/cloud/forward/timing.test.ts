import * as assert from 'assert'
import { sessionRollupPayload, wireTiming, type SessionRollupInput } from '../../../cloud/forward/buildSessionRollup'
import { validateRollupPayload } from '../../../cloud/forward/validate'
import { wirePayload } from '../../../cloud/forward/sender'

// `session.timing`: where duration_ms went, as millisecond counts only. Sent only to a cloud whose
// /api/roster/me lists `timing` in accepts_session_fields.

const BASE: SessionRollupInput = {
  sessionId: '33333333-3333-4333-8333-333333333333', source: 'claude_code', model: 'claude-sonnet-5',
  startTime: '2026-12-01T10:00:00.000Z', durationMs: 100_000, totalLlmCalls: 2,
  inputTokens: 10_000, outputTokens: 500, cacheReadTokens: 0, cacheCreateTokens: 0,
  errors: 0, toolCounts: {}, filesChanged: [], dataSource: 'log', sourceRank: 2,
}
const BUILD = { hostId: '0a0a0a0a-1111-4111-8111-aaaaaaaaaaaa' }

suite('cloud/forward: timing', () => {
  test('numbers only, summing to duration_ms, and valid against the rollup schema', () => {
    const p = sessionRollupPayload({ ...BASE, timing: { activeMs: 60_000, waitMs: 30_000, idleMs: 10_000, modelMs: 40_000, toolMs: 20_000 } }, BUILD)
    const t = p.session!.timing!
    assert.deepStrictEqual(t, { active_ms: 60_000, wait_ms: 30_000, idle_ms: 10_000, model_ms: 40_000, tool_ms: 20_000 })
    assert.strictEqual(t.active_ms + (t.wait_ms ?? 0) + t.idle_ms, p.session!.duration_ms)
    assert.deepStrictEqual(validateRollupPayload(p), [])
    for (const v of Object.values(t)) assert.strictEqual(typeof v, 'number')
  })

  test('model_ms and tool_ms are left out when not reported', () => {
    const t = sessionRollupPayload({ ...BASE, timing: { activeMs: 100_000, waitMs: 0, idleMs: 0 } }, BUILD).session!.timing!
    assert.deepStrictEqual(t, { active_ms: 100_000, wait_ms: 0, idle_ms: 0 })
  })

  test('a log-file trace sends no wait_ms: its record has no permission prompts, so the wait is unknown, not zero', () => {
    const p = sessionRollupPayload({ ...BASE, waitMeasured: false, timing: { activeMs: 70_000, waitMs: 0, idleMs: 30_000 } }, BUILD)
    const t = p.session!.timing!
    assert.deepStrictEqual(t, { active_ms: 70_000, idle_ms: 30_000 })
    assert.ok(!('wait_ms' in t))
    assert.deepStrictEqual(validateRollupPayload(p), [])
  })

  test('no timing without input, and none for a zero-length trace', () => {
    assert.strictEqual(sessionRollupPayload(BASE, BUILD).session!.timing, undefined)
    assert.strictEqual(wireTiming({ activeMs: 0, waitMs: 0, idleMs: 0 }, 0), undefined)
  })

  test('the parts are re-fitted so they still sum to the wire duration', () => {
    // The input claims more wait and idle than the trace lasted: idle is trimmed first, then wait.
    const t = wireTiming({ activeMs: 0, waitMs: 90_000, idleMs: 90_000 }, 100_000)!
    assert.strictEqual(t.idle_ms, 90_000)
    assert.strictEqual(t.wait_ms, 10_000)
    assert.strictEqual(t.active_ms, 0)
    assert.strictEqual(t.active_ms + (t.wait_ms ?? 0) + t.idle_ms, 100_000)
  })

  test('a negative or non-finite part reads as zero, never as a negative count', () => {
    const t = wireTiming({ activeMs: 0, waitMs: -5, idleMs: Number.NaN, modelMs: -1 }, 1000)!
    assert.deepStrictEqual(t, { active_ms: 1000, wait_ms: 0, idle_ms: 0, model_ms: 0 })
  })

  test('dropped from a queued payload for a cloud that does not list timing', () => {
    const p = sessionRollupPayload({ ...BASE, timing: { activeMs: 100_000, waitMs: 0, idleMs: 0 } }, BUILD)
    assert.strictEqual(wirePayload(p, { acceptsSessionFields: ['skills'] } as never).session!.timing, undefined)
    assert.deepStrictEqual(wirePayload(p, { acceptsSessionFields: ['timing'] } as never).session!.timing, p.session!.timing)
  })

  test('the schema refuses a timing that carries anything but counts', () => {
    const p = sessionRollupPayload({ ...BASE, timing: { activeMs: 100_000, waitMs: 0, idleMs: 0 } }, BUILD)
    const bad = JSON.parse(JSON.stringify(p))
    bad.session.timing.note = 'free text'
    assert.ok(validateRollupPayload(bad).length > 0)
    const worse = JSON.parse(JSON.stringify(p))
    worse.session.timing.wait_ms = '5s'
    assert.ok(validateRollupPayload(worse).length > 0)
  })
})
