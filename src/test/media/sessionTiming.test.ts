import * as assert from 'assert'
import * as webview from '../../../media/src/sessionTiming'
import { computeTraceTiming as srcTiming } from '../../sessionTiming'

const T0 = Date.parse('2026-12-16T09:00:00.000Z')
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString()
const MIN = 60_000

type E = webview.TimingEntry
const llm = (offset: number, d: number): E => ({ type: 'llm', timestamp: at(offset), durationMs: d })
const tool = (offset: number, d: number): E => ({ type: 'tool', timestamp: at(offset), durationMs: d })
const wait = (offset: number, d: number): E => ({ type: 'user_input', timestamp: at(offset), durationMs: d })

suite('media sessionTiming: where a trace\'s time went', () => {
  test('the three parts add up to the duration', () => {
    // 0 to 1 min work, a 10 minute gap (idle), then 1 min of work and a 30 s wait inside it.
    const timeline = [llm(0, MIN), tool(11 * MIN, MIN), wait(11 * MIN + 10_000, 30_000)]
    const t = webview.computeTraceTiming(timeline, 12 * MIN)!
    assert.strictEqual(t.idleMs, 10 * MIN)
    assert.strictEqual(t.waitMs, 30_000)
    assert.strictEqual(t.activeMs + t.waitMs + t.idleMs, 12 * MIN)
  })

  test('a gap of exactly five minutes is not idle', () => {
    const t = webview.computeTraceTiming([llm(0, MIN), llm(6 * MIN, MIN)], 7 * MIN)!
    assert.strictEqual(t.idleMs, 0)
    assert.strictEqual(t.activeMs, 7 * MIN)
  })

  test('no duration or no timeline means not reported', () => {
    assert.strictEqual(webview.computeTraceTiming(undefined, MIN), undefined)
    assert.strictEqual(webview.computeTraceTiming([], MIN), undefined)
    assert.strictEqual(webview.computeTraceTiming([llm(0, 1000)], 0), undefined)
  })

  test('the webview copy matches src/sessionTiming.ts on the same input', () => {
    const cases: Array<[E[], number]> = [
      [[llm(0, MIN), tool(11 * MIN, MIN), wait(11 * MIN + 10_000, 30_000)], 12 * MIN],
      [[llm(0, 5000), tool(5000, 2000), llm(8000, 1000)], 9000],
      [[llm(0, MIN), llm(30 * MIN, MIN)], 20 * MIN],
      [[wait(0, 90_000), llm(90_000, 1000)], 91_000],
    ]
    for (const [timeline, dur] of cases) {
      const a = webview.computeTraceTiming(timeline, dur)!
      const b = srcTiming(timeline, dur)!
      assert.deepStrictEqual(a, { activeMs: b.activeMs, waitMs: b.waitMs, idleMs: b.idleMs })
    }
  })

  test('working time breaks down into model, tools and the gaps between steps', () => {
    // 10 s trace: model 0-4 s (1 s to first token), tool 4-9 s, then a 1 s gap before the end.
    const timeline = [{ ...llm(0, 4000), ttft: 1000 }, tool(4000, 5000)]
    const b = webview.computeBreakdown(timeline, 10_000)!
    assert.strictEqual(b.modelMs, 4000)
    assert.strictEqual(b.ttftMs, 1000)
    assert.strictEqual(b.toolMs, 5000)
    assert.strictEqual(b.betweenMs, 1000)
    // 4,000 + 5,000 + 1,000 = 10,000 = the working time.
    assert.strictEqual(b.modelMs + b.toolMs + b.betweenMs, b.activeMs)
    assert.strictEqual(b.activeMs, 10_000)
  })

  test('overlapping spans are counted once, and a tool wins over the model call it overlaps', () => {
    // Two tools run side by side for 4 s; a model call overlaps the first 2 s of them.
    const timeline = [tool(0, 4000), tool(0, 4000), llm(0, 2000)]
    const b = webview.computeBreakdown(timeline, 4000)!
    assert.strictEqual(b.toolMs, 4000)
    assert.strictEqual(b.modelMs, 0)
    assert.strictEqual(b.betweenMs, 0)
  })

  test('a permission prompt inside a tool is waiting time, not tool time', () => {
    // A 10 s tool with a 6 s prompt inside it: 4 s of tool, 6 s waiting.
    const b = webview.computeBreakdown([tool(0, 10_000), wait(1000, 6000)], 10_000)!
    assert.strictEqual(b.waitMs, 6000)
    assert.strictEqual(b.toolMs, 4000)
    assert.strictEqual(b.modelMs + b.toolMs + b.betweenMs, b.activeMs)
  })

  test('the breakdown always agrees with the split Cloud receives', () => {
    const timeline = [llm(0, MIN), tool(11 * MIN, MIN), wait(11 * MIN + 10_000, 30_000)]
    const b = webview.computeBreakdown(timeline, 12 * MIN)!
    const t = srcTiming(timeline, 12 * MIN)!
    assert.deepStrictEqual([b.activeMs, b.waitMs, b.idleMs], [t.activeMs, t.waitMs, t.idleMs])
  })

  test('a log whose steps carry no durations is working vs idle only, never "all between steps"', () => {
    // Claude Code's transcript: every step is a point in time. 0 to 2 min of steps, a 10 minute gap.
    const timeline = [llm(0, 0), tool(MIN, 0), llm(2 * MIN, 0), llm(12 * MIN, 0)]
    const b = webview.computeBreakdown(timeline, 12 * MIN)!
    assert.strictEqual(b.stepsTimed, false)
    assert.deepStrictEqual([b.modelMs, b.toolMs, b.betweenMs], [0, 0, 0])
    assert.strictEqual(b.unsplitMs, b.activeMs)
    assert.strictEqual(b.idleMs, 10 * MIN)
    // Timed tools but untimed model calls would push the model time into the gaps: not split either.
    assert.strictEqual(webview.computeBreakdown([llm(0, 0), tool(1000, 2000)], 5000)!.stepsTimed, false)
  })

  test('sumBreakdown counts the untimed traces and keeps their working time whole', () => {
    const timed = webview.computeBreakdown([llm(0, 4000), tool(4000, 6000)], 10_000)
    const untimed = webview.computeBreakdown([llm(0, 0), llm(3000, 0)], 5000)
    const s = webview.sumBreakdown([timed, untimed])!
    assert.strictEqual(s.untimedTraces, 1)
    assert.strictEqual(s.stepsTimed, true)
    assert.strictEqual(s.unsplitMs, 5000)
    // 4,000 model + 6,000 tools + 0 between + 5,000 untimed = 15,000 working.
    assert.strictEqual(s.modelMs + s.toolMs + s.betweenMs + s.unsplitMs, s.activeMs)
    assert.strictEqual(webview.sumBreakdown([untimed])!.stepsTimed, false)
  })

  test('slowestSteps adds up calls of one tool and ranks them', () => {
    const named = (offset: number, d: number, label: string): E & { label: string } => ({ ...tool(offset, d), label })
    const slow = webview.slowestSteps([named(0, 2000, 'Bash npm test'), named(2000, 1000, 'Read a.ts'), named(3000, 1500, 'Read b.ts'), llm(4500, 500)], 2)
    // Read: 1,000 + 1,500 = 2,500; Bash: 2,000; the model call (500) is third and cut off.
    assert.deepStrictEqual(slow, [{ name: 'Read', ms: 2500 }, { name: 'Bash', ms: 2000 }])
  })

  test('sumBreakdown leaves out traces that could not be split', () => {
    const a = webview.computeBreakdown([llm(0, 4000), tool(4000, 6000)], 10_000)
    const s = webview.sumBreakdown([a, undefined, a])!
    assert.strictEqual(s.traces, 2)
    assert.strictEqual(s.modelMs, 8000)
    assert.strictEqual(s.toolMs, 12_000)
    assert.strictEqual(s.totalMs, 20_000)
    assert.strictEqual(webview.sumBreakdown([undefined]), undefined)
  })

  test('sharePct rounds and survives a zero total', () => {
    // 90,000 ÷ 120,000 = 0.75 = 75%
    assert.strictEqual(webview.sharePct(90_000, 120_000), 75)
    assert.strictEqual(webview.sharePct(1, 3), 33)
    assert.strictEqual(webview.sharePct(5, 0), 0)
  })
})
