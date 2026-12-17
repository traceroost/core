import * as assert from 'assert'
import { computeTraceTiming, IDLE_GAP_MS, type TimingEntry } from '../sessionTiming'

// Where a trace's wall-clock time went: active, waiting on a permission prompt, idle. The three
// always add up to the trace's duration; model and tool time are parts of it, only when logged.

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString()
const e = (type: TimingEntry['type'], offsetMs: number, durationMs: number): TimingEntry => ({ type, timestamp: at(offsetMs), durationMs })
const MIN = 60_000

suite('sessionTiming', () => {
  test('a continuous trace is all active, and model and tool time are parts of it', () => {
    const t = computeTraceTiming([e('llm', 0, 4000), e('tool', 4000, 2000), e('llm', 6000, 3000)], 9000)!
    assert.deepStrictEqual(t, { activeMs: 9000, waitMs: 0, idleMs: 0, modelMs: 7000, toolMs: 2000 })
  })

  test('a gap over five minutes is idle, a gap of exactly five is not', () => {
    const over = computeTraceTiming([e('llm', 0, 1000), e('llm', 1000 + IDLE_GAP_MS + 1, 1000)], 2000 + IDLE_GAP_MS + 1)!
    assert.strictEqual(over.idleMs, IDLE_GAP_MS + 1)
    assert.strictEqual(over.activeMs, 2000)
    const exact = computeTraceTiming([e('llm', 0, 1000), e('llm', 1000 + IDLE_GAP_MS, 1000)], 2000 + IDLE_GAP_MS)!
    assert.strictEqual(exact.idleMs, 0)
    assert.strictEqual(exact.activeMs, 2000 + IDLE_GAP_MS)
  })

  test('a session left open overnight reads as mostly idle, not as a long task', () => {
    const night = 9 * 60 * MIN
    const t = computeTraceTiming([e('llm', 0, 5000), e('llm', night, 5000)], night + 5000)!
    assert.strictEqual(t.idleMs, night - 5000)
    assert.strictEqual(t.activeMs, 10_000)
  })

  test('permission prompt time is wait, and is taken out of the tool that contained it', () => {
    // The tool span (10s) holds a 7s prompt: 3s of tool work, 7s of waiting.
    const t = computeTraceTiming([e('llm', 0, 2000), e('tool', 2000, 10_000), e('user_input', 2500, 7000), e('llm', 12_000, 1000)], 13_000)!
    assert.strictEqual(t.waitMs, 7000)
    assert.strictEqual(t.toolMs, 3000)
    assert.strictEqual(t.activeMs, 6000)
    assert.strictEqual(t.activeMs + t.waitMs + t.idleMs, 13_000)
  })

  test('a user-input row with no duration adds no wait', () => {
    const t = computeTraceTiming([e('user_input', 0, 0), e('llm', 100, 900)], 1000)!
    assert.strictEqual(t.waitMs, 0)
    assert.strictEqual(t.activeMs, 1000)
  })

  test('model and tool time are absent, not zero, when the agent logged no durations', () => {
    const t = computeTraceTiming([e('llm', 0, 0), e('tool', 500, 0), e('llm', 1000, 0)], 1500)!
    assert.strictEqual('modelMs' in t, false)
    assert.strictEqual('toolMs' in t, false)
    assert.strictEqual(t.activeMs, 1500)
  })

  test('parallel calls cannot push model or tool time past the duration', () => {
    const t = computeTraceTiming([e('llm', 0, 8000), e('llm', 0, 8000), e('tool', 0, 8000)], 8000)!
    assert.strictEqual(t.modelMs, 8000)
    assert.ok((t.toolMs ?? 0) <= 8000)
  })

  test('a running background task is not an idle gap', () => {
    const t = computeTraceTiming([e('llm', 0, 1000), e('background', 1000, 20 * MIN), e('llm', 21 * MIN, 1000)], 21 * MIN + 1000)!
    assert.strictEqual(t.idleMs, 0)
    assert.strictEqual('toolMs' in t, false)
  })

  test('the parts add up to the duration whatever the inputs', () => {
    const timelines: TimingEntry[][] = [
      [e('llm', 0, 500), e('llm', 20 * MIN, 500)],
      [e('tool', 0, 50_000), e('user_input', 0, 90_000)],
      [e('llm', 0, 1)],
    ]
    for (const tl of timelines) {
      const total = 60 * MIN
      const t = computeTraceTiming(tl, total)!
      assert.strictEqual(t.activeMs + t.waitMs + t.idleMs, total)
      assert.ok(t.activeMs >= 0 && t.waitMs >= 0 && t.idleMs >= 0)
    }
  })

  test('not reported (undefined) without a duration or a usable timeline', () => {
    assert.strictEqual(computeTraceTiming(undefined, 1000), undefined)
    assert.strictEqual(computeTraceTiming([], 1000), undefined)
    assert.strictEqual(computeTraceTiming([e('llm', 0, 10)], 0), undefined)
    assert.strictEqual(computeTraceTiming([{ type: 'llm', timestamp: 'not a date', durationMs: 5 }], 1000), undefined)
    assert.strictEqual(computeTraceTiming([{ type: 'llm', timestamp: '', durationMs: 5 }], Number.NaN), undefined)
  })
})
