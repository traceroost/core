import * as assert from 'assert'
import { buildWaterfallAxis, rulerTicks } from '../../../media/src/waterfallAxis'

const MIN = 60_000
const HOUR = 60 * MIN
const step = (offsetMs: number, durationMs = 0) => ({ offsetMs, durationMs })
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≉ ${b}`)

suite('waterfallAxis', () => {
  test('no stretch over five minutes: the axis is linear, as before', () => {
    const axis = buildWaterfallAxis([step(0, 30_000), step(60_000, 4 * MIN), step(6 * MIN, MIN)], 7 * MIN)
    assert.deepStrictEqual(axis.gaps, [])
    near(axis.x(3.5 * MIN), 50)
    near(axis.msAt(50), 3.5 * MIN)
    assert.deepStrictEqual(rulerTicks(axis), [0, 20, 40, 60, 80, 100])
  })

  test('a session left open overnight: the idle night becomes one narrow band and the work fills the rest', () => {
    // 10 minutes of work, 20 hours of nothing, 10 more minutes of work.
    const steps = [step(0, 2 * MIN), step(5 * MIN, 5 * MIN), step(10 * MIN + 20 * HOUR, 4 * MIN), step(16 * MIN + 20 * HOUR, 4 * MIN)]
    const axis = buildWaterfallAxis(steps, 20 * MIN + 20 * HOUR)
    assert.strictEqual(axis.gaps.length, 1)
    const g = axis.gaps[0]
    assert.strictEqual(g.startMs, 10 * MIN)
    assert.strictEqual(g.endMs, 10 * MIN + 20 * HOUR)
    near(g.toPct - g.fromPct, 4)
    // Each 10 minutes of work gets half of the remaining 96%.
    near(axis.x(10 * MIN), 48)
    near(axis.x(10 * MIN + 20 * HOUR), 52)
    near(axis.x(20 * MIN + 20 * HOUR), 100)
    // On the old linear axis that first 10 minutes was under 1% of the width.
    assert.ok(axis.x(5 * MIN) > 20)
  })

  test('steps without durations (log-only traces): gaps between their moments still collapse', () => {
    const axis = buildWaterfallAxis([step(0), step(MIN), step(3 * HOUR), step(3 * HOUR + 2 * MIN)], 3 * HOUR + 2 * MIN)
    assert.strictEqual(axis.gaps.length, 1)
    // Three active minutes share 96%: one before the band, two after it.
    near(axis.x(MIN), 32)
    near(axis.x(3 * HOUR + MIN), 68)
  })

  test('idle before the first step and after the last one collapses too', () => {
    const axis = buildWaterfallAxis([step(HOUR, 2 * MIN)], 3 * HOUR)
    assert.deepStrictEqual(axis.gaps.map(g => [g.startMs, g.endMs]), [[0, HOUR], [HOUR + 2 * MIN, 3 * HOUR]])
    near(axis.gaps[0].fromPct, 0)
    near(axis.gaps[1].toPct, 100)
  })

  test('a step running through a quiet stretch keeps it from counting as idle', () => {
    const axis = buildWaterfallAxis([step(0, HOUR), step(30 * MIN, MIN), step(HOUR, MIN)], HOUR + MIN)
    assert.deepStrictEqual(axis.gaps, [])
  })

  test('many gaps share at most a quarter of the width', () => {
    const steps = Array.from({ length: 20 }, (_, i) => step(i * HOUR, MIN))
    const axis = buildWaterfallAxis(steps, 19 * HOUR + MIN)
    assert.strictEqual(axis.gaps.length, 19)
    near(axis.gaps.reduce((sum, g) => sum + g.toPct - g.fromPct, 0), 24)
  })

  test('x and msAt are inverses outside the bands, and x never decreases', () => {
    const axis = buildWaterfallAxis([step(0, 2 * MIN), step(3 * HOUR, 5 * MIN)], 3 * HOUR + 5 * MIN)
    let last = -1
    for (let t = 0; t <= 3 * HOUR + 5 * MIN; t += MIN) {
      const x = axis.x(t)
      assert.ok(x >= last)
      last = x
    }
    for (const t of [MIN, 3 * HOUR + 2 * MIN]) near(axis.msAt(axis.x(t)), t)
  })

  test('ruler ticks stay clear of the bands, which carry their own label', () => {
    // 10 minutes, then 5 hours idle, then 30 minutes: the band sits at 24% to 28%.
    const axis = buildWaterfallAxis([step(0, 10 * MIN), step(5 * HOUR, 30 * MIN)], 5 * HOUR + 30 * MIN)
    near(axis.gaps[0].fromPct, 24)
    assert.deepStrictEqual(rulerTicks(axis), [0, 40, 60, 80, 100])
  })

  test('a zero or missing duration does not divide by zero', () => {
    const axis = buildWaterfallAxis([], 0)
    near(axis.x(0), 0)
    assert.deepStrictEqual(axis.gaps, [])
  })
})
