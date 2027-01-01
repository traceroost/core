/**
 * What a recorded tour draws on top of the dashboard, for demo/capture-gif.ts: a caption bar
 * that says what the current stop shows, and a pointer that moves to each control before it is
 * clicked. A screencast records what Chromium paints, and the real mouse pointer isn't painted,
 * so without a drawn one the views change with nothing on screen to say why.
 *
 * Neither is part of the product, and `demo:show` / `demo:tour` don't install them: there a person
 * is watching the real window and moving the real mouse.
 *
 * The caption bar sits under the dashboard, not over it: the viewport is made taller by
 * CAPTION_HEIGHT and the dashboard is told to stop above the bar, so it covers nothing.
 */

type Page = import('playwright').Page
type Locator = import('playwright').Locator

/** How the tour clicks and labels its stops. `plainStage` is the unrecorded default. */
export interface Stage {
  /** Clicks `target`; resolves false (never throws) if it couldn't. */
  click(target: Locator): Promise<boolean>
  /** Shows `text` in the caption bar; null empties it. */
  caption(text: string | null): Promise<void>
}

export const plainStage: Stage = {
  click: target => target.click({ timeout: 5000 }).then(() => true).catch(() => false),
  caption: async () => {},
}

export const CAPTION_HEIGHT = 46

// Runs in the page before any of its own scripts. Builds nothing until it's first used, so a page
// load is untouched until the tour starts talking.
function overlayScript(opts: { theme: 'dark' | 'light'; captionHeight: number }) {
  const dark = opts.theme === 'dark'
  const w = window as unknown as Record<string, unknown>
  let bar: HTMLDivElement | null = null
  let text: HTMLSpanElement | null = null
  let cursor: HTMLDivElement | null = null

  function host(): HTMLElement {
    return document.body ?? document.documentElement
  }

  function ensureBar() {
    if (bar && bar.isConnected) return
    bar = document.createElement('div')
    bar.setAttribute('aria-hidden', 'true')
    Object.assign(bar.style, {
      position: 'fixed', left: '0', right: '0', bottom: '0', height: opts.captionHeight + 'px',
      zIndex: '2147483646', pointerEvents: 'none', display: 'none', alignItems: 'center', gap: '12px',
      padding: '0 22px', boxSizing: 'border-box',
      background: dark ? 'rgba(16, 20, 24, 0.96)' : 'rgba(255, 255, 255, 0.97)',
      borderTop: `1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}`,
      font: '600 15px/1.2 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      color: dark ? '#f2f5f7' : '#14181c', letterSpacing: '0.005em',
    } as Partial<CSSStyleDeclaration>)
    const dot = document.createElement('span')
    Object.assign(dot.style, { width: '4px', height: '20px', borderRadius: '2px', background: '#14b8a6', flex: '0 0 auto' })
    text = document.createElement('span')
    text.style.flex = '1 1 auto'
    const site = document.createElement('span')
    site.textContent = 'traceroost.com'
    Object.assign(site.style, { font: '500 13px/1 Inter, system-ui, sans-serif', color: dark ? 'rgba(242,245,247,0.55)' : 'rgba(20,24,28,0.5)', flex: '0 0 auto' })
    bar.append(dot, text, site)
    // The dashboard fills the viewport (#sa-wrap is 100vh): make it stop above the bar, so the bar
    // covers nothing and the recording is the dashboard at its own height with a caption under it.
    // And the status line that lists running git commands (App.tsx GitCommandStatusBar) is hidden:
    // each line starts with the repo's path, which on a scratch instance is a temp directory.
    const style = document.createElement('style')
    style.textContent =
      `#sa-wrap { height: calc(100vh - ${opts.captionHeight}px) !important; }\n` +
      'div[role="status"][title*=": git "] { display: none !important; }'
    document.head?.appendChild(style)
    host().appendChild(bar)
  }

  function ensureCursor() {
    if (cursor && cursor.isConnected) return
    cursor = document.createElement('div')
    cursor.setAttribute('aria-hidden', 'true')
    Object.assign(cursor.style, {
      position: 'fixed', left: '0', top: '0', width: '22px', height: '22px', zIndex: '2147483647',
      pointerEvents: 'none', transform: 'translate(-60px, -60px)',
    } as Partial<CSSStyleDeclaration>)
    // A plain arrow, white with a dark edge so it reads on both themes.
    cursor.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M3 2 L3 18 L7.2 14.2 L10 20.5 L12.8 19.3 L10.1 13.2 L15.8 13.2 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>'
    host().appendChild(cursor)
  }

  // The bar is there from the first paint, empty until the first caption, so the layout never
  // jumps mid-recording.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => (w.__demoCaption as (t: null) => void)(null))
  else queueMicrotask(() => (w.__demoCaption as (t: null) => void)(null))

  w.__demoCaption = (t: string | null) => {
    ensureBar()
    if (!bar || !text) return
    text.textContent = t ?? ''
    bar.style.display = 'flex'
  }
  w.__demoMoveTo = (x: number, y: number) => {
    ensureCursor()
    if (cursor) cursor.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
  }
  w.__demoPulse = (x: number, y: number) => {
    const ring = document.createElement('div')
    Object.assign(ring.style, {
      position: 'fixed', left: `${x - 14}px`, top: `${y - 14}px`, width: '28px', height: '28px',
      borderRadius: '50%', border: '2px solid #14b8a6', zIndex: '2147483646', pointerEvents: 'none',
      opacity: '0.9', transition: 'transform 320ms ease-out, opacity 320ms ease-out',
    } as Partial<CSSStyleDeclaration>)
    host().appendChild(ring)
    requestAnimationFrame(() => { ring.style.transform = 'scale(1.6)'; ring.style.opacity = '0' })
    setTimeout(() => ring.remove(), 400)
  }
}

/** Installs the overlay on every page of `context`'s pages from the next load on. */
export async function installOverlay(context: import('playwright').BrowserContext, theme: 'dark' | 'light'): Promise<void> {
  await context.addInitScript(overlayScript, { theme, captionHeight: CAPTION_HEIGHT })
}

/** Draws the overlay on a page whose document the init script never saw, such as one built with
 *  page.setContent (capture-gif.ts's stills). A no-op where it's already there. */
export async function ensureOverlay(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const has = await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).__demoCaption === 'function')
  if (!has) await page.evaluate(overlayScript, { theme, captionHeight: CAPTION_HEIGHT })
}

/** A Stage that moves the drawn pointer to each target and pulses it before clicking, and writes
 *  captions into the bar. `speed` scales the pointer's dwell, like the tour's own pauses. */
export function recordedStage(page: Page, speed: number): Stage {
  // Where the drawn pointer is, so each move starts from the last one. It enters from the
  // bottom right, off the dashboard, the first time.
  const vp = page.viewportSize() ?? { width: 1000, height: 700 }
  let at = { x: vp.width * 0.82, y: vp.height - CAPTION_HEIGHT - 40 }
  const moveTo = (x: number, y: number) =>
    page.evaluate(([px, py]) => (window as unknown as { __demoMoveTo(x: number, y: number): void }).__demoMoveTo(px, py), [x, y])

  return {
    async click(target) {
      try {
        await target.scrollIntoViewIfNeeded({ timeout: 5000 })
        const box = await target.boundingBox()
        if (box) {
          const x = box.x + Math.min(box.width / 2, 40)
          const y = box.y + box.height / 2
          // Moved in steps from here rather than by a CSS transition: the screencast only gets a
          // frame when the page paints, and in headless Chromium a transition is painted a frame
          // or two at a time, so the pointer jumped. Each step is a paint of its own.
          const steps = 6
          for (let i = 1; i <= steps; i++) {
            const t = 1 - Math.pow(1 - i / steps, 3) // ease out
            await moveTo(at.x + (x - at.x) * t, at.y + (y - at.y) * t)
            await page.waitForTimeout(40 / speed)
          }
          at = { x, y }
          await page.waitForTimeout(180 / speed)
          await page.evaluate(([px, py]) => (window as unknown as { __demoPulse(x: number, y: number): void }).__demoPulse(px, py), [x, y])
        }
        await target.click({ timeout: 5000 })
        // Park the real mouse on the caption bar, which takes no events, so the dashboard shows no
        // hover state or tooltip for a pointer nobody can see.
        await page.mouse.move(4, vp.height - 4)
        return true
      } catch {
        return false
      }
    },
    async caption(text) {
      await page.evaluate(t => (window as unknown as { __demoCaption(t: string | null): void }).__demoCaption(t), text).catch(() => {})
    },
  }
}
