import * as assert from 'assert'
import { onWheel, START, PUSH_PX, HINT_PX, GESTURE_GAP_MS, RESET_MS, COOLDOWN_MS, type PushState, type WheelInput } from '../../../media/src/sectionScroll'

const bottom = { atTop: false, atBottom: true, canNext: true, canPrev: true }
const top = { atTop: true, atBottom: false, canNext: true, canPrev: true }
const middle = { atTop: false, atBottom: false, canNext: true, canPrev: true }

/** Feeds wheel events spaced `everyMs` apart; returns the last result and whether any advanced. */
function feed(state: PushState, events: number, deltaY: number, everyMs: number, start: number, pos: Pick<WheelInput, 'atTop' | 'atBottom' | 'canNext' | 'canPrev'>) {
  let s = state
  let advanced: string | null = null
  let last = onWheel(s, { deltaY, ...pos, now: start })
  s = last.state
  advanced = last.advance
  for (let n = 1; n < events && !advanced; n++) {
    last = onWheel(s, { deltaY, ...pos, now: start + n * everyMs })
    s = last.state
    advanced = last.advance
  }
  return { last, state: s, advanced }
}

suite('sectionScroll: scrolling hard at the end of a section', () => {
  test('a push of enough travel at the bottom opens the next section', () => {
    // 4 events of 100 px: 100, 200, 300, 400. The fourth reaches 360 and advances.
    const r = feed(START, 4, 100, 30, 1000, bottom)
    assert.strictEqual(r.advanced, 'next')
  })

  test('a push short of the travel does not, and shows a hint with progress', () => {
    const r = feed(START, 2, 100, 30, 1000, bottom)
    assert.strictEqual(r.advanced, null)
    assert.strictEqual(r.last.hint?.direction, 'next')
    assert.strictEqual(r.last.hint?.progress, 200 / PUSH_PX)
  })

  test('a tiny nudge shows no hint', () => {
    const r = onWheel(START, { deltaY: HINT_PX - 1, ...bottom, now: 1000 })
    assert.strictEqual(r.hint, null)
  })

  test('scrolling hard at the top opens the previous section', () => {
    assert.strictEqual(feed(START, 4, -100, 30, 1000, top).advanced, 'prev')
  })

  test('nothing happens in the middle of a section', () => {
    const r = feed(START, 10, 100, 30, 1000, middle)
    assert.strictEqual(r.advanced, null)
    assert.strictEqual(r.last.hint, null)
  })

  test('the last section has no next, the first has no previous', () => {
    assert.strictEqual(feed(START, 10, 100, 30, 1000, { ...bottom, canNext: false }).advanced, null)
    assert.strictEqual(feed(START, 10, -100, 30, 1000, { ...top, canPrev: false }).advanced, null)
  })

  test('the momentum of the scroll that reached the bottom does not count', () => {
    // Reaching the bottom mid-fling: events keep arriving 16 ms apart, never pausing, so the
    // push never begins however far the fling carries on.
    let s = START
    let advanced: string | null = null
    for (let n = 0; n < 40; n++) {
      const pos = n < 5 ? middle : bottom
      const r = onWheel(s, { deltaY: 100, ...pos, now: 1000 + n * 16 })
      s = r.state
      advanced = advanced ?? r.advance
    }
    assert.strictEqual(advanced, null)
  })

  test('a fresh push after the fling has stopped does count', () => {
    let s = feed(START, 10, 100, 16, 1000, middle).state
    s = onWheel(s, { deltaY: 0, ...bottom, now: 2000 }).state
    const r = feed(s, 4, 100, 30, 2000 + GESTURE_GAP_MS + 50, bottom)
    assert.strictEqual(r.advanced, 'next')
  })

  test('slow mouse-wheel clicks add up while they stay within the reset window', () => {
    // 4 clicks of 100 px, 300 ms apart: each pause is over the gesture gap, under the reset.
    const r = feed(START, 4, 100, 300, 1000, bottom)
    assert.strictEqual(r.advanced, 'next')
  })

  test('a long pause forgets a push that was under way', () => {
    let r = feed(START, 3, 100, 30, 1000, bottom)
    assert.strictEqual(r.advanced, null)
    // 300 of 360 pushed, then a pause longer than the reset window: the next click starts over.
    r = feed(r.state, 1, 100, 30, 1060 + RESET_MS + 100, bottom)
    assert.strictEqual(r.advanced, null)
    assert.strictEqual(r.last.state.pushed, 100)
  })

  test('one fling opens one section: the cooldown ignores what follows', () => {
    const first = feed(START, 4, 100, 30, 1000, bottom)
    assert.strictEqual(first.advanced, 'next')
    const during = feed(first.state, 20, 100, 30, 1000 + 4 * 30, bottom)
    assert.strictEqual(during.advanced, null)
    assert.ok(COOLDOWN_MS > 20 * 30, 'the test covers less than the cooldown')
  })

  test('reversing direction restarts the push', () => {
    const r1 = feed(START, 2, 100, 30, 1000, bottom)
    const r2 = onWheel(r1.state, { deltaY: -100, ...bottom, atTop: false, now: 1100 })
    assert.strictEqual(r2.advance, null)
    assert.strictEqual(r2.state.pushed, 0)
  })
})
