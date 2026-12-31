/**
 * The guided tab tour — shared by `demo/browser.ts` (interactive, headed) and
 * `demo/capture-gif.ts` (records it to video). One sequence, one place to tune pause
 * lengths, so the two never drift apart.
 *
 * The real top-level tab bar (media/src/App.tsx TABS) — sessions/analytics/patterns,
 * selected via `button[data-tab="${id}"]`. A previous version of this
 * list (efficiency/tokens/files/summaries/recommendations/errors/agents/timeline/
 * traces/latency/tools/automation) didn't match any current `data-tab` value, so
 * every step's isVisible() check silently failed and the tour clicked nothing at
 * all — none of those are top-level tabs; most are sections *inside* Sessions'
 * expand-in-place detail view or Analytics' scrolling page, and Automation/Alerts
 * live in the Alerts panel behind the header bell. See tourSessionDetail() and
 * tourAlertsPanel() below for those.
 */

import { plainStage, type Stage } from './overlay'

export interface TourTab {
  id: string
  label: string
  pauseMs: number
  /** Caption a recording shows on landing (demo/overlay.ts); demo:show shows none. */
  caption: string
}

// `id` stays 'sessions' — the internal data-tab value never changed, only the visible label
// (see media/src/App.tsx's own comment on its TABS array). Kept in sync here so the log text
// matches what's actually on screen.
// The per-tab pause is only the *landing* pause now: Analytics and Advisor are long scrolling
// pages whose charts sit below the fold, so each one hands off to tourSectionRail() immediately
// and spends its time down the page instead of sitting on the top of it. The Traces pause is
// short for the same reason — the table is the first thing on screen while the tour's own
// start-up wait runs, so by the time this fires it has already been read.
export const TOUR_TABS: TourTab[] = [
  { id: 'sessions',  label: 'Traces',    pauseMs: 1000, caption: 'Every agent session as it lands: cost, tokens, signals and outcome' },
  { id: 'analytics', label: 'Analytics', pauseMs: 1200, caption: 'Analytics: what your agents cost, and what the spend bought' },
  { id: 'patterns',  label: 'Advisor',   pauseMs: 1200, caption: 'Advisor: what to change to get the same work done for less' },
]

type Page = import('playwright').Page
type Logger = (msg: string) => void

export interface SectionRail {
  /** The tab's content wrapper — '#analytics-content', '#patterns-content'. */
  contentSel: string
  /** The menu's aria-label, i.e. ViewNav's `label` prop. */
  railLabel: string
  /** How long to hold each view, keyed by the menu button's `data-view` id. */
  pauseMs: Record<string, number>
  /** Hold for a view this map doesn't name, so a newly added one still gets screen time. */
  defaultMs: number
  /** Caption a recording shows on each view, by `data-view` id. */
  captions: Record<string, string>
  /** Views left out on purpose, by `data-view` id, each with the reason the log prints. */
  skip?: Record<string, string>
}

// Chart-heavy views get the longest hold — the point of the walk is the graphs. Ids are the
// `data-view` values from media/src/state.ts's ANALYTICS_VIEWS / ADVISOR_VIEWS; a renamed or
// added view falls back to defaultMs rather than dropping out, and the log names whatever it
// actually clicked.
export const ANALYTICS_RAIL: SectionRail = {
  contentSel: '#analytics-content',
  railLabel: 'Analytics views',
  defaultMs: 3000,
  pauseMs: {
    cost: 3400,
    output: 3600,
    efficiency: 3200,
    agents: 2200,
  },
  captions: {
    cost: 'Spend per day, by agent and model',
    output: 'What the tokens bought: work merged, committed or still uncommitted',
    efficiency: 'Where effort is wasted: costly back-and-forth and low cache reuse',
    agents: 'Claude Code, Codex and Copilot side by side on the same kind of work',
  },
}

export const ADVISOR_RAIL: SectionRail = {
  contentSel: '#patterns-content',
  railLabel: 'Advisor views',
  defaultMs: 2400,
  pauseMs: {
    recommendations: 3400,
  },
  captions: {
    recommendations: 'Advisor: what to change to spend less, ranked by what it costs you',
  },
  // Both are true to the product and empty in a demo, so the recording spent 3s on two blank
  // views. Instruction files reports the scratch repo as having none (and prints its temp path),
  // and Results waits for a suggestion to be applied and for traces to come in after it, which a
  // replay can't do. Cloud's home page shows a measured change from its own fixtures instead.
  skip: {
    instructions: 'a demo repo has no instruction files to show',
    results: 'empty until a suggestion is applied and traces arrive after it',
  },
}

// Walks a tab's left-hand view menu (media/src/ViewNav.tsx), holding on each view. Buttons are
// taken by position rather than by name so that a view this file doesn't know about is still
// visited; each click swaps the one view shown, which is why this drives the menu instead of
// scrolling the page by hand.
export async function tourSectionRail(
  page: Page, rail: SectionRail, speed: number, log: Logger, stage: Stage = plainStage,
): Promise<void> {
  const nav = page.locator(`${rail.contentSel} nav[aria-label="${rail.railLabel}"]`).first()
  const visible = await nav.isVisible().catch(() => false)
  if (!visible) {
    log(`  ! ${rail.railLabel}: view menu not visible; every view SKIPPED`)
    return
  }

  const buttons = nav.locator('button[data-view]')
  const count = await buttons.count().catch(() => 0)
  if (count === 0) {
    log(`  ! ${rail.railLabel}: menu has no views; views SKIPPED`)
    return
  }

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i)
    const label = (await btn.getAttribute('data-view').catch(() => null)) ?? `view ${i + 1}`
    const skipWhy = rail.skip?.[label]
    if (skipWhy) {
      log(`  - ${label} left out on purpose (${skipWhy})`)
      continue
    }
    const ms = rail.pauseMs[label] ?? rail.defaultMs
    const clicked = await stage.click(btn)
    if (!clicked) {
      log(`  ! ${rail.railLabel}: "${label}" would not click; view SKIPPED`)
      continue
    }
    await stage.caption(rail.captions[label] ?? null)
    log(`  → ${label} (${ms / 1000}s)`)
    await page.waitForTimeout(ms / speed)
  }
}

// The trace a recording opens: Claude's "Build an inventory service" chapter of the story, which
// has four signals and an edit the agent undid, so its Overview and Waterfall have something to
// say (demo/capture-stills.ts picks the same one for Cloud's stills). demo:show passes none and
// opens the first row, as it always has.
export const DEMO_TRACE: { agent: RegExp; prompt: RegExp } = { agent: /Claude/, prompt: /inventory service/i }

// The row to open: the DEMO_TRACE row if it has landed, else the first row.
function traceRow(page: Page, pick?: typeof DEMO_TRACE) {
  const rows = page.locator('#sessions-content table tbody tr')
  if (!pick) return rows.first()
  return rows.filter({ hasText: pick.agent }).filter({ hasText: pick.prompt }).first()
}

/** Waits (up to `timeoutMs`) for the DEMO_TRACE row to be in the Traces table. */
export async function waitForDemoTrace(page: Page, timeoutMs: number): Promise<boolean> {
  return traceRow(page, DEMO_TRACE).waitFor({ state: 'attached', timeout: timeoutMs }).then(() => true).catch(() => false)
}

// Expands one session (Sessions tab's expand-in-place row) and walks its internal
// Overview/Waterfall/Flow nav: these are tabs with no data-tab attribute, so matched by
// accessible name instead. Counts like "Waterfall (12)" are appended dynamically, hence the regex
// match rather than exact text.
export async function tourSessionDetail(
  page: Page, speed: number, log: Logger, stage: Stage = plainStage, pick?: typeof DEMO_TRACE,
): Promise<void> {
  const rows = page.locator('#sessions-content table tbody tr')
  try {
    await rows.first().waitFor({ state: 'visible', timeout: 15000 })
  } catch {
    log('  (no sessions rendered yet, skipping session detail walkthrough)')
    return
  }

  let row = traceRow(page, pick)
  if (pick && !(await row.count().catch(() => 0))) {
    log('  ! the demo trace has not landed; opening the first row instead')
    row = rows.first()
  }
  log('  → expanding a session')
  await stage.click(row)
  await page.waitForTimeout(600 / speed)

  // Waterfall is the drawn one, so it holds longest. Flow holds briefly: for one trace its graph
  // is mostly empty space (demo/capture-stills.ts left it out of Cloud's stills for the same
  // reason).
  //
  // Tools is deliberately not in this list (owner's call, 2026-11-08): the detail nav's Tools
  // table is the stop the demo can most afford to lose, and the time goes to the charts
  // instead. Files is left out too: it's a two-row table, and on a scratch instance each row is
  // the scratch directory's full temp path. Both are left out here rather than given ms: 0 so
  // that they don't flicker past, and named here rather than silently absent so nobody reads
  // either as the role/name bug this function's comment below describes.
  const sections: Array<{ name: RegExp; label: string; ms: number; caption: string }> = [
    { name: /^Overview$/,  label: 'Overview',  ms: 2600, caption: 'Open a trace: its numbers, its signals, and what to tell the agent' },
    { name: /^Waterfall/,  label: 'Waterfall', ms: 3200, caption: 'Every model call and tool call on a timeline, with its tokens and cost' },
    { name: /^Flow/,       label: 'Flow',      ms: 1600, caption: 'How each turn led to the tools it called' },
  ]
  // role="tab", not "button" — the detail nav became a real tablist in 255e38b (2026-10-23,
  // "dialog semantics for drawers"). This loop asked for role 'button' until 2026-11-08, so
  // every isVisible() check failed and the tour expanded a row and then showed only Overview:
  // the same silent-skip the header comment above describes, in a second place. Hence the
  // loud log on a miss — a skipped section must never again look like a successful run.
  const detail = page.locator('#sessions-content')
  for (const { name, label, ms, caption } of sections) {
    const tab = detail.getByRole('tab', { name })
    const visible = await tab.first().isVisible().catch(() => false)
    if (!visible) {
      log(`  ! session detail: ${label} not found; section SKIPPED (check its role/name)`)
      continue
    }
    // Overview is already showing once the row opens: captioning it is enough.
    if (label !== 'Overview') await stage.click(tab.first())
    await stage.caption(caption)
    log(`  → session detail: ${label} (${ms / 1000}s)`)
    if (label === 'Waterfall') {
      await page.waitForTimeout((ms * 0.4) / speed)
      await lightUpSignal(page, stage, log)
      await page.waitForTimeout((ms * 0.6) / speed)
    } else {
      await page.waitForTimeout(ms / speed)
    }
  }

  // Collapse: click the same row again, back under the Traces caption.
  await stage.click(row)
  await stage.caption(TOUR_TABS[0].caption)
  await page.waitForTimeout(300 / speed)
}

// Picks the Waterfall's first signal chip, which shades the steps behind that signal: the
// Waterfall's own answer to "where did it go wrong", and something visibly happening on a view
// that would otherwise just sit there.
async function lightUpSignal(page: Page, stage: Stage, log: Logger): Promise<void> {
  const chip = page.locator('#sessions-content .wf-ev-chip').first()
  if (!(await chip.isVisible().catch(() => false))) {
    log('  (this trace has no signal evidence to light up)')
    return
  }
  if (await stage.click(chip)) log('  → lit up the first signal\'s steps')
}

// Automation and Alerts aren't top-level tabs — they live in the Alerts panel behind the
// header bell (App.tsx BellButton, media/src/AlertsPanel.tsx). Its accessible name starts
// "Alerts" (followed by the triggered count, when there is one).
export async function tourAlertsPanel(page: Page, speed: number, log: Logger, stage: Stage = plainStage): Promise<void> {
  const bell = page.locator('.tabs-icons').getByRole('button', { name: /^Alerts/ })
  const visible = await bell.isVisible().catch(() => false)
  if (!visible) return

  log('  → Alerts panel (Active, Configure, Automation: 3.6s)')
  await stage.click(bell)
  await stage.caption('Alerts when something goes wrong, and automations that step in')
  const panel = page.getByRole('dialog', { name: 'Alerts' })
  await page.waitForTimeout(1200 / speed)
  for (const tab of ['Configure', 'Automation']) {
    await stage.click(panel.getByRole('tab', { name: tab }))
    await page.waitForTimeout(1200 / speed)
  }
  // Close via Escape, not a second click on the bell — the panel is a `position:fixed;
  // top:0; right:0` sheet that, once open, sits on top of the same top-right corner the
  // bell lives in, so a second click there hits the panel instead and Playwright
  // (correctly) refuses to click a different element than the one it resolved. Escape is
  // the panel's own documented close path (see its "×" button's title="Close (Esc)").
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300 / speed)
}

// Export isn't a tab any more — it became a drawer over the Traces table in 60a25a7
// ("Export and Import become drawers, not tabs"), opened by the "Export…" button in the filter
// row (App.tsx, rendered with the paging controls) and closed with Escape, like the Alerts
// panel. That commit dropped the old 'export'/'import' entries from TOUR_TABS without putting
// anything in their place, so the demo stopped showing the redacted export at all.
export async function tourExportDrawer(page: Page, speed: number, log: Logger, stage: Stage = plainStage): Promise<void> {
  const btn = page.getByRole('button', { name: /^Export…$/ })
  const visible = await btn.first().isVisible().catch(() => false)
  if (!visible) {
    log('  ! Export… button not visible; export drawer SKIPPED')
    return
  }

  log('  → Export drawer (scope, Redacted / Full: 3s)')
  await stage.click(btn.first())
  await stage.caption('Export traces, redacted or in full')
  const drawer = page.getByRole('dialog', { name: 'Export traces' })
  const opened = await drawer
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  // A drawer that never opened would record 4.5s of an unchanged table — which is exactly how
  // this stop first went wrong, and it looked like a clean run in the log. Say so instead.
  if (!opened) {
    const expanded = await btn.first().getAttribute('aria-expanded').catch(() => null)
    log(`  ! Export drawer never became visible (button aria-expanded=${expanded}) ; stop is DEAD AIR`)
  }
  await page.waitForTimeout(3000 / speed)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(600 / speed)
}

export interface RunTourOptions {
  speed: number
  log: Logger
  /** ms to wait before the first tab switch, letting the first batch of replayed spans land. */
  initialWaitMs?: number
  /** How to click and caption (demo/overlay.ts). Defaults to plain clicks and no captions. */
  stage?: Stage
  /** Open DEMO_TRACE in the Traces stop instead of the first row. */
  demoTrace?: boolean
}

/** Runs the full tour: waits for data, walks every tab in TOUR_TABS (with the Sessions
 *  detail nav and Alerts panel folded in at the right points), then returns to Sessions —
 *  the most useful default landing tab, and the frame a recording should end on. */
export async function runTour(page: Page, opts: RunTourOptions): Promise<void> {
  // 2s, not 3: this wait is recorded, and what it records is a half-filled table. The replay
  // keeps streaming all the way through the tour, so every later stop sees more rows than this
  // one does however long it waits, and tourSessionDetail() has its own 15s wait for a row
  // before it tries to expand anything.
  const { speed, log, initialWaitMs = 2000, stage = plainStage } = opts
  const pick = opts.demoTrace ? DEMO_TRACE : undefined
  await stage.caption(TOUR_TABS[0].caption)
  await page.waitForTimeout(initialWaitMs)

  for (const { id, label, pauseMs, caption } of TOUR_TABS) {
    const btn = page.locator(`button[data-tab="${id}"]`)
    const visible = await btn.isVisible().catch(() => false)
    if (!visible) continue

    await stage.click(btn)
    await stage.caption(caption)
    log(`  → ${label} tab (${pauseMs / 1000}s)`)
    await page.waitForTimeout(pauseMs / speed)

    // Sessions: also expand a card and walk its Overview/Waterfall/Flow detail nav —
    // those live inside the row, not the top-level tab bar.
    if (id === 'sessions') await tourSessionDetail(page, speed, log, stage, pick)

    // Analytics: walk every view in its menu. A flat pause on the tab would show only the first
    // view (Cost) and none of the other charts. Then the Alerts panel, which is the natural point to
    // surface Automation/Alerts: they live behind the header bell, not in a tab of their own.
    if (id === 'analytics') {
      await tourSectionRail(page, ANALYTICS_RAIL, speed, log, stage)
      await tourAlertsPanel(page, speed, log, stage)
    }

    // Advisor: walk its views too (Recommendations; see ADVISOR_RAIL.skip for the other two).
    if (id === 'patterns') await tourSectionRail(page, ADVISOR_RAIL, speed, log, stage)
  }

  // Return to Sessions after the tour — the most useful default landing tab.
  await stage.click(page.locator('button[data-tab="sessions"]'))
  await stage.caption(TOUR_TABS[0].caption)
  await page.waitForTimeout(800 / speed)

  // Export last, over the Traces table: the drawer reports how many traces match the current
  // filters, so it reads best once the whole replay has landed. Closing it leaves the recording
  // on the Traces table, the frame it should end on.
  await tourExportDrawer(page, speed, log, stage)
}

/** One stop of the short tour: a caption, and what to do before holding on it. */
interface HomeStop {
  caption: string
  holdMs: number
  /** Gets to the stop; its caption shows as soon as this returns. */
  go(page: Page, stage: Stage, log: Logger): Promise<void>
  /** Something done on the stop while it holds, `atMs` into the hold. */
  act?: { atMs: number; run(page: Page, stage: Stage, log: Logger): Promise<void> }
}

async function openTab(page: Page, stage: Stage, id: string): Promise<void> {
  // Each tab is a `.panel` that scrolls on its own, and a tab opened after the scrolled-down
  // Waterfall landed partway down its own page for a moment. Every panel is scrolled to the top
  // on both sides of the click: before, so the switch lands at the top; after, in case the new
  // panel kept a scroll position of its own.
  const top = () => page.evaluate(() => {
    document.querySelectorAll<HTMLElement>('#sa-main, .panel').forEach(el => el.scrollTo(0, 0))
  }).catch(() => {})
  await top()
  await stage.click(page.locator(`button[data-tab="${id}"]`))
  await top()
}

async function openView(page: Page, stage: Stage, rail: SectionRail, view: string, log: Logger): Promise<void> {
  const btn = page.locator(`${rail.contentSel} nav[aria-label="${rail.railLabel}"] button[data-view="${view}"]`)
  if (!(await stage.click(btn))) log(`  ! ${rail.railLabel}: "${view}" would not click`)
}

/**
 * The short tour, for TraceRoost Cloud's home page: one stop per thing the product does for you,
 * in the order the page argues it (see one trace in depth, see what it costs, get advice), about
 * 15 seconds before any stills are added after it. It expects the replay to have landed already:
 * nothing here waits for data to arrive, because a home page visitor should see a full product
 * from the first frame, not a table filling up.
 */
export const HOME_STOPS: HomeStop[] = [
  {
    caption: 'Every agent session, with its cost, tokens, signals and outcome',
    holdMs: 2400,
    go: async () => {},
  },
  {
    caption: 'Open a trace to see what went wrong, and what to tell the agent',
    holdMs: 3000,
    go: async (page, stage, log) => {
      const row = traceRow(page, DEMO_TRACE)
      if (!(await stage.click(row))) {
        log('  ! the demo trace would not open; opening the first row')
        await stage.click(traceRow(page))
      }
    },
  },
  {
    caption: 'Every model call and tool call on a timeline, with its cost',
    holdMs: 3800,
    go: async (page, stage, log) => {
      const tab = page.locator('#sessions-content').getByRole('tab', { name: /^Waterfall/ }).first()
      if (!(await stage.click(tab))) log('  ! Waterfall would not open')
    },
    act: { atMs: 1100, run: (page, stage, log) => lightUpSignal(page, stage, log) },
  },
  {
    caption: 'What your agents cost, per day and per agent',
    holdMs: 2600,
    go: async (page, stage, log) => {
      await openTab(page, stage, 'analytics')
      await openView(page, stage, ANALYTICS_RAIL, 'cost', log)
    },
  },
  {
    caption: 'Ranked advice for getting the same work done for less',
    holdMs: 2800,
    go: async (page, stage, log) => {
      await openTab(page, stage, 'patterns')
      await openView(page, stage, ADVISOR_RAIL, 'recommendations', log)
    },
  },
]

export async function runHomeTour(page: Page, opts: { speed: number; log: Logger; stage: Stage }): Promise<void> {
  const { speed, log, stage } = opts
  for (const stop of HOME_STOPS) {
    await stop.go(page, stage, log)
    await stage.caption(stop.caption)
    log(`  → ${stop.caption} (${stop.holdMs / 1000}s)`)
    const started = Date.now()
    if (stop.act) {
      await page.waitForTimeout(stop.act.atMs / speed)
      await stop.act.run(page, stage, log)
    }
    await page.waitForTimeout(Math.max(0, stop.holdMs / speed - (Date.now() - started)))
  }
}

/**
 * The install page's loop, for TraceRoost Cloud's /install: what you see once it's running.
 * Recorded while the replay is still sending, so sessions visibly arrive in the Traces table;
 * then the newest Claude session is opened to its Overview and Waterfall. About 13 seconds.
 */
export async function runInstallTour(page: Page, opts: { speed: number; log: Logger; stage: Stage }): Promise<void> {
  const { speed, log, stage } = opts
  await stage.caption('Every session your agents run shows up here, live')
  log('  → Traces, sessions arriving (5.5s)')
  await page.waitForTimeout(5500 / speed)

  const row = page.locator('#sessions-content table tbody tr').filter({ hasText: /Claude/ }).last()
  if (!(await stage.click(row))) log('  ! no Claude session to open')
  await stage.caption('Open one to see what it cost, and what went wrong')
  log('  → Overview (3.2s)')
  await page.waitForTimeout(3200 / speed)

  const tab = page.locator('#sessions-content').getByRole('tab', { name: /^Waterfall/ }).first()
  if (!(await stage.click(tab))) log('  ! Waterfall would not open')
  await stage.caption('Every model call and tool call on a timeline, with its cost')
  log('  → Waterfall (3.6s)')
  await page.waitForTimeout(3600 / speed)
}
