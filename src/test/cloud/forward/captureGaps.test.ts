import * as assert from 'assert'
import { sessionRollupPayload, wireCaptureGaps, type SessionRollupInput } from '../../../cloud/forward/buildSessionRollup'
import { validateRollupPayload } from '../../../cloud/forward/validate'
import { wirePayload } from '../../../cloud/forward/sender'

// `session.capture_gaps`: where a trace's own record is damaged or cut short (captureGaps.ts), as
// fixed codes and counts only. Sent only to a cloud whose /api/roster/me lists `capture_gaps` in
// accepts_session_fields.

const BASE: SessionRollupInput = {
  sessionId: '44444444-4444-4444-8444-444444444444', source: 'codex', model: 'gpt-5.6-luna',
  startTime: '2026-12-01T10:00:00.000Z', durationMs: 100_000, totalLlmCalls: 2,
  inputTokens: 10_000, outputTokens: 500, cacheReadTokens: 0, cacheCreateTokens: 0,
  errors: 0, toolCounts: {}, filesChanged: [], dataSource: 'log', sourceRank: 2,
}
const BUILD = { hostId: '0a0a0a0a-1111-4111-8111-aaaaaaaaaaaa' }

suite('cloud/forward: capture_gaps', () => {
  test('codes and counts only, valid against the rollup schema', () => {
    const p = sessionRollupPayload({ ...BASE, captureGaps: [{ code: 'unfinished_steps', count: 2 }, { code: 'unreadable_lines', count: 1 }] }, BUILD)
    // In the schema's code order, whatever order they came in.
    assert.deepStrictEqual(p.session!.capture_gaps, [{ code: 'unreadable_lines', count: 1 }, { code: 'unfinished_steps', count: 2 }])
    assert.deepStrictEqual(validateRollupPayload(p), [])
  })

  test('absent when the capture is whole', () => {
    assert.strictEqual(sessionRollupPayload(BASE, BUILD).session!.capture_gaps, undefined)
    assert.strictEqual(sessionRollupPayload({ ...BASE, captureGaps: [] }, BUILD).session!.capture_gaps, undefined)
  })

  test('each code once, zero or negative counts dropped, huge counts clamped', () => {
    assert.deepStrictEqual(wireCaptureGaps([
      { code: 'missing_usage', count: 0 }, { code: 'unfinished_steps', count: 5e9 }, { code: 'unfinished_steps', count: 1 },
    ]), [{ code: 'unfinished_steps', count: 1_000_000 }])
    assert.strictEqual(wireCaptureGaps([{ code: 'missing_usage', count: -3 }]), undefined)
  })

  test('dropped from a queued payload for a cloud that does not list capture_gaps', () => {
    const p = sessionRollupPayload({ ...BASE, captureGaps: [{ code: 'missing_usage', count: 1 }] }, BUILD)
    assert.strictEqual(wirePayload(p, { acceptsSessionFields: ['timing'] } as never).session!.capture_gaps, undefined)
    assert.deepStrictEqual(wirePayload(p, { acceptsSessionFields: ['capture_gaps'] } as never).session!.capture_gaps, p.session!.capture_gaps)
  })

  test('the schema refuses an unknown code or anything but a count', () => {
    const p = sessionRollupPayload({ ...BASE, captureGaps: [{ code: 'missing_usage', count: 1 }] }, BUILD)
    const unknown = JSON.parse(JSON.stringify(p))
    unknown.session.capture_gaps[0].code = 'something_else'
    assert.ok(validateRollupPayload(unknown).length > 0)
    const text = JSON.parse(JSON.stringify(p))
    text.session.capture_gaps[0].note = 'free text'
    assert.ok(validateRollupPayload(text).length > 0)
  })
})
