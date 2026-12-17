import * as assert from 'assert'
import * as webview from '../../../media/src/captureGaps'
import { CAPTURE_GAP_CODES as SRC_CODES } from '../../captureGaps'

const MIN = 60_000
const NOW = Date.parse('2026-12-16T12:00:00.000Z')
/** A trace that ended `agoMs` before NOW. */
const trace = (agoMs: number, captureGaps?: webview.CaptureGap[]) =>
  ({ startTime: new Date(NOW - agoMs - MIN).toISOString(), durationMs: MIN, captureGaps })

suite('media captureGaps: partial capture in the dashboard', () => {
  test('the webview knows every code src/captureGaps.ts can store', () => {
    assert.deepStrictEqual([...webview.CAPTURE_GAP_CODES], [...SRC_CODES])
  })

  test('no gaps is whole', () => {
    assert.strictEqual(webview.captureState(trace(0), NOW), 'whole')
  })

  test('unfinished steps on a trace that is still active read as in progress, then partial once it goes quiet', () => {
    const gaps: webview.CaptureGap[] = [{ code: 'unfinished_steps', count: 1 }]
    assert.strictEqual(webview.captureState(trace(2 * MIN, gaps), NOW), 'running')
    assert.strictEqual(webview.captureState(trace(webview.STILL_RUNNING_MS + MIN, gaps), NOW), 'partial')
  })

  test('unreadable lines or missing usage are partial even on a fresh trace', () => {
    assert.strictEqual(webview.captureState(trace(0, [{ code: 'unreadable_lines', count: 1 }]), NOW), 'partial')
    assert.strictEqual(webview.captureState(trace(0, [{ code: 'unfinished_steps', count: 1 }, { code: 'missing_usage', count: 1 }]), NOW), 'partial')
  })

  test('the Capture filter splits traces into whole and partial; in-progress traces count as whole', () => {
    const whole = trace(0)
    const running = trace(MIN, [{ code: 'unfinished_steps', count: 1 }])
    const partial = trace(0, [{ code: 'unreadable_lines', count: 3 }])
    const all = [whole, running, partial]
    assert.deepStrictEqual(all.filter(s => webview.matchesCaptureFilter(s, 'whole', NOW)), [whole, running])
    assert.deepStrictEqual(all.filter(s => webview.matchesCaptureFilter(s, 'partial', NOW)), [partial])
    assert.strictEqual(all.filter(s => webview.matchesCaptureFilter(s, 'all', NOW)).length, 3)
  })

  test('descriptions name the count and use no em dashes', () => {
    for (const code of webview.CAPTURE_GAP_CODES) {
      for (const count of [1, 4]) {
        const text = webview.describeGap({ code, count }) + webview.gapShort({ code, count })
        assert.ok(text.includes(String(count)), text)
        assert.ok(!text.includes('—'), text)
      }
    }
  })
})
