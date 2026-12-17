import * as assert from 'assert'
import { buildWaterfallAxis, formatGap, layoutRuler } from '../../../media/src/waterfallAxis'

const fmt = (ms: number) => (ms / 1000).toFixed(0) + 's'

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const step = (offsetMs: number, durationMs = 0) => ({ offsetMs, durationMs })
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≉ ${b}`)

suite('waterfallAxis', () => {
  test('no stretch over five minutes: the axis is linear, as before', () => {
    const axis = buildWaterfallAxis([step(0, 30_000), step(60_000, 4 * MIN), step(6 * MIN, MIN)], 7 * MIN)
    assert.deepStrictEqual(axis.gaps, [])
    near(axis.x(3.5 * MIN), 50)
    near(axis.msAt(50), 3.5 * MIN)
    assert.deepStrictEqual(layoutRuler(axis, 800, fmt).map(l => l.pct), [0, 20, 40, 60, 80, 100])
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

  test('gap labels say how much time the band skips, short enough to sit over it', () => {
    assert.strictEqual(formatGap(7 * MIN), '+7m')
    assert.strictEqual(formatGap(40 * MIN), '+40m')
    assert.strictEqual(formatGap(3 * HOUR), '+3h')
    assert.strictEqual(formatGap(2.5 * HOUR), '+2.5h')
    assert.strictEqual(formatGap(19.84 * HOUR), '+20h')
    assert.strictEqual(formatGap(72 * HOUR), '+3d')
  })

  // Bursts separated by gaps of 3h, 12m, 40m, 8h and 7m: the case whose labels ran together.
  const bursts = () => {
    const offsets = [0, 3 * HOUR, 3 * HOUR + 14 * MIN, 3 * HOUR + 56 * MIN, 11 * HOUR + 58 * MIN, 12 * HOUR + 7 * MIN]
    return buildWaterfallAxis(offsets.map(o => step(o, 2 * MIN)), 12 * HOUR + 9 * MIN)
  }
  const extents = (labels: ReturnType<typeof layoutRuler>, width: number) => labels.map(l => {
    const w = l.text.length * 6.5
    const x = l.pct / 100 * width
    const from = l.align === 'start' ? x : l.align === 'end' ? x - w : x - w / 2
    return { from, to: from + w }
  })

  for (const width of [900, 400, 160]) {
    test(`ruler labels never touch, ${width}px wide`, () => {
      const labels = layoutRuler(bursts(), width, fmt)
      const ex = extents(labels, width)
      for (let k = 1; k < ex.length; k++) assert.ok(ex[k].from >= ex[k - 1].to + 10, JSON.stringify(labels))
      for (const e of ex) assert.ok(e.from >= -1 && e.to <= width + 1)
    })
  }

  test('with bands, the ruler is the start, the label of each band and the end; narrow, start and end win', () => {
    const axis = bursts()
    const wide = layoutRuler(axis, 900, fmt)
    assert.deepStrictEqual(wide.map(l => l.text), ['0s', '+3h', '+12m', '+40m', '+8h', '+7m', fmt(axis.durationMs)])
    const narrow = layoutRuler(axis, 160, fmt)
    assert.deepStrictEqual(narrow.filter(l => l.kind === 'tick').map(l => l.pct), [0, 100])
    assert.ok(narrow.filter(l => l.kind === 'gap').length < 5, JSON.stringify(narrow))
  })

  test('when two band labels compete for the same room, the longer stretch keeps its label', () => {
    // A 6h gap and a 9m gap with only a short burst between them.
    const axis = buildWaterfallAxis([step(0, 30 * MIN), step(6 * HOUR + 30 * MIN, 30 * SEC), step(6 * HOUR + 40 * MIN, 30 * MIN)], 7 * HOUR + 10 * MIN)
    assert.strictEqual(axis.gaps.length, 2)
    const gaps = layoutRuler(axis, 600, fmt).filter(l => l.kind === 'gap').map(l => l.text)
    assert.deepStrictEqual(gaps, ['+6h'])
  })

  test('the start and end labels keep a wide berth from a band label', () => {
    const labels = layoutRuler(bursts(), 900, fmt)
    const ex = extents(labels, 900)
    for (let k = 1; k < labels.length; k++) {
      if (labels[k].kind !== labels[k - 1].kind) assert.ok(ex[k].from >= ex[k - 1].to + 36, JSON.stringify(labels))
    }
  })

  test('a zero or missing duration does not divide by zero', () => {
    const axis = buildWaterfallAxis([], 0)
    near(axis.x(0), 0)
    assert.deepStrictEqual(axis.gaps, [])
  })
})
