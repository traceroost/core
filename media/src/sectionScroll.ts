// Scroll hard at the end of a section to move to the next one (or at the start, to the previous).
// Used by the left menu on Analytics and Advisor (ViewNav.tsx); cloud's rail has the same rule in
// src/lib/section-scroll.ts, so the two products behave alike. Pure: wheel events in, what to do
// out, so the rule is tested without a browser.
//
// A scroll only counts when it is a fresh push made while already at the edge. The momentum of
// the scroll that carried you to the bottom (a trackpad keeps sending events for a second) never
// advances. The push itself is light: about two mouse-wheel clicks or one short trackpad flick,
// with a hint and progress bar from the first click so it is clear something is about to happen.

/** Wheel travel, in pixels, a push has to add up to before the next section opens. A mouse-wheel
 *  click is about 100, so two clicks. */
export const PUSH_PX = 180
/** Travel before the "keep scrolling" hint appears: a trackpad touch, or one wheel click. */
export const HINT_PX = 20
/** A pause this long means the last scroll has stopped and a new push begins. Trackpad momentum
 *  sends an event every ~16 ms, so this is far longer than any fling's gaps. */
export const GESTURE_GAP_MS = 120
/** A pause this long forgets a push that was under way. */
export const RESET_MS = 900
/** After a section opens, wheel events are ignored this long, so one fling opens one section. */
export const COOLDOWN_MS = 600

export type Direction = 'next' | 'prev'

export interface PushState {
  lastWheelAt: number
  /** The direction of a push that began at an edge; null when none is under way. */
  active: Direction | null
  pushed: number
  cooldownUntil: number
}

export const START: PushState = { lastWheelAt: -Infinity, active: null, pushed: 0, cooldownUntil: 0 }

export interface WheelInput {
  deltaY: number
  atTop: boolean
  atBottom: boolean
  /** There is a section after / before this one. */
  canNext: boolean
  canPrev: boolean
  /** Milliseconds, any monotonic clock. */
  now: number
}

export interface WheelResult {
  state: PushState
  /** Open this section now. */
  advance: Direction | null
  /** The push under way, for the hint; null when there is none or it is still tiny. */
  hint: { direction: Direction; progress: number } | null
}

export function onWheel(s: PushState, i: WheelInput): WheelResult {
  const gap = i.now - s.lastWheelAt
  const base: PushState = { ...s, lastWheelAt: i.now }
  if (i.now < s.cooldownUntil || i.deltaY === 0) return { state: base, advance: null, hint: null }

  const dir: Direction = i.deltaY > 0 ? 'next' : 'prev'
  const atEdge = dir === 'next' ? i.atBottom && i.canNext : i.atTop && i.canPrev

  let active = gap > RESET_MS ? null : s.active
  let pushed = gap > RESET_MS ? 0 : s.pushed
  if (!atEdge || (active !== null && active !== dir)) {
    active = null
    pushed = 0
  }
  if (atEdge && active === null && gap > GESTURE_GAP_MS) active = dir

  if (!atEdge || active !== dir) return { state: { ...base, active: null, pushed: 0 }, advance: null, hint: null }

  pushed += Math.abs(i.deltaY)
  if (pushed >= PUSH_PX) {
    return { state: { lastWheelAt: i.now, active: null, pushed: 0, cooldownUntil: i.now + COOLDOWN_MS }, advance: dir, hint: null }
  }
  return {
    state: { ...base, active, pushed },
    advance: null,
    hint: pushed >= HINT_PX ? { direction: dir, progress: pushed / PUSH_PX } : null,
  }
}

/** Whether something between the pointer and the scroller can still scroll that way, so a wheel
 *  over a scrollable table or code block scrolls it instead of moving on. */
export function innerCanScroll(target: EventTarget | null, scroller: Element, deltaY: number): boolean {
  let el = target instanceof Element ? target : null
  while (el && el !== scroller) {
    const oy = getComputedStyle(el).overflowY
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
      if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true
      if (deltaY < 0 && el.scrollTop > 0) return true
    }
    el = el.parentElement
  }
  return false
}
