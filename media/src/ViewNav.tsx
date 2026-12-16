import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { START, innerCanScroll, onWheel, RESET_MS, type Direction, type PushState } from './sectionScroll'

// Left-hand menu for the Analytics and Advisor tabs: each item is a view, and only the chosen view
// renders. The same structure as cloud's Analytics and Advisor pages, where each view is a `?view=`
// URL. Items never come and go with the data: a view with nothing to show says why instead, so the
// menu reads the same every time. Each item carries a one-line hint so the label alone doesn't
// have to say where something lives.

export interface ViewNavItem<T extends string> {
  id: T
  label: string
  hint: string
  /** A small count after the label (Recommendations' pending items); omitted when 0. */
  badge?: number
}

export function ViewNav<T extends string>({ label, title, items, active, onSelect, children }: {
  /** The menu's accessible name, e.g. "Analytics views". */
  label: string
  /** The small heading over the items, e.g. "Analytics". */
  title: string
  items: ViewNavItem<T>[]
  active: T
  onSelect: (id: T) => void
  children: ComponentChildren
}) {
  const shellRef = useRef<HTMLDivElement>(null)
  const select = (id: T) => {
    onSelect(id)
    // The tab's panel is the scroller (base.css), not the document: start the new view at its top.
    const scroller = shellRef.current?.closest('.panel')
    if (scroller) scroller.scrollTop = 0
  }

  // Scrolling hard past the end of a view opens the next one, past the start the previous one
  // (sectionScroll.ts). Reads the current position on every wheel event, so it needs no state of
  // its own beyond the hint.
  const [hint, setHint] = useState<{ direction: Direction; label: string; progress: number } | null>(null)
  const latest = useRef({ items, active, select })
  latest.current = { items, active, select }
  useEffect(() => {
    const scroller = shellRef.current?.closest('.panel')
    if (!scroller) return
    let state: PushState = START
    let clear: ReturnType<typeof setTimeout> | undefined
    const onWheelEvent = (e: Event) => {
      const w = e as WheelEvent
      if (w.ctrlKey || w.metaKey || w.deltaY === 0 || Math.abs(w.deltaX) > Math.abs(w.deltaY)) return
      const { items: list, active: current, select: pick } = latest.current
      const at = list.findIndex(it => it.id === current)
      if (at < 0 || innerCanScroll(w.target, scroller, w.deltaY)) return
      const r = onWheel(state, {
        deltaY: w.deltaY,
        atTop: scroller.scrollTop <= 0,
        atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4,
        canNext: at < list.length - 1,
        canPrev: at > 0,
        now: performance.now(),
      })
      state = r.state
      clearTimeout(clear)
      if (r.advance) {
        setHint(null)
        pick(list[r.advance === 'next' ? at + 1 : at - 1].id)
      } else if (r.hint) {
        setHint({ direction: r.hint.direction, label: list[r.hint.direction === 'next' ? at + 1 : at - 1].label, progress: r.hint.progress })
        clear = setTimeout(() => setHint(null), RESET_MS)
      } else {
        setHint(null)
      }
    }
    scroller.addEventListener('wheel', onWheelEvent, { passive: true })
    return () => {
      scroller.removeEventListener('wheel', onWheelEvent)
      clearTimeout(clear)
    }
  }, [])
  return (
    <div class="view-nav-shell" ref={shellRef}>
      <nav class="view-nav-rail" aria-label={label}>
        <div class="view-nav-title" aria-hidden="true">{title}</div>
        {items.map(it => {
          const on = it.id === active
          return (
            <button
              key={it.id}
              type="button"
              data-view={it.id}
              class={on ? 'active' : undefined}
              aria-current={on ? 'page' : undefined}
              onClick={() => select(it.id)}
            >
              <span class="view-nav-label">
                {it.label}
                {it.badge ? <span class="view-nav-badge" aria-label={`${it.badge} pending`}>{it.badge}</span> : null}
              </span>
              <span class="view-nav-hint">{it.hint}</span>
            </button>
          )
        })}
      </nav>
      <div class="view-nav-content">
        <div class="view-nav-push view-nav-push-top" aria-hidden="true">
          {hint?.direction === 'prev' && <PushPill text={`Keep scrolling for previous: ${hint.label}`} progress={hint.progress} />}
        </div>
        {children}
        <div class="view-nav-push view-nav-push-bottom" aria-hidden="true">
          {hint?.direction === 'next' && <PushPill text={`Keep scrolling for next: ${hint.label}`} progress={hint.progress} />}
        </div>
      </div>
    </div>
  )
}

/** The hint shown while pushing past either end of a view: what comes next, and how far along the
 *  push is. */
function PushPill({ text, progress }: { text: string; progress: number }) {
  return (
    <span class="view-nav-push-pill">
      {text}
      <span class="view-nav-push-bar"><span style={`width:${Math.round(Math.min(1, progress) * 100)}%`} /></span>
    </span>
  )
}

/** A view's title and the one question it answers, at the top of every view. */
export function ViewHeader({ title, question }: { title: string; question: string }) {
  return (
    <div class="view-header">
      <h2>{title}</h2>
      <p>{question}</p>
    </div>
  )
}

/** A section's heading inside a view. `id` keeps deep links and tests stable. */
export function ViewSection({ id, title, tip, window: span, helpAnchor, onHelp, children }: {
  id: string
  title: string
  tip?: string
  /** A short muted label beside the title: the section's own window when it doesn't follow the
   *  time filter ("Last 14 days"), or a caveat about its figures ("Approximate"). */
  window?: string
  helpAnchor?: string
  onHelp?: (anchor: string) => void
  children: ComponentChildren
}) {
  return (
    <section class="view-section" id={id}>
      <div class="view-section-head">
        <h3
          class={tip ? 'has-metric-tip' : undefined}
          data-tip={tip}
          tabIndex={tip ? 0 : undefined}
        >{title}</h3>
        {span && <span class="view-section-window">{span}</span>}
        {helpAnchor && onHelp && (
          <button type="button" class="view-section-help" onClick={() => onHelp(helpAnchor)} title="Learn more" aria-label={`Learn more about ${title}`}>?</button>
        )}
      </div>
      {children}
    </section>
  )
}

/** A view's empty state: what's missing and why, in place of a section that has no data. */
export function ViewEmpty({ children }: { children: ComponentChildren }) {
  return <div class="view-empty">{children}</div>
}
