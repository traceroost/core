import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * The header's icon-only buttons (App.tsx) draw just an SVG — each needs an accessible name of
 * its own, or a screen reader announces a row of unlabeled "button"s. The less-used actions
 * (Action log, Model rates, Make a suggestion) sit behind More, each with its name in words.
 */
test('header icon buttons have accessible names; More holds the less-used actions', async ({ page }) => {
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  for (const name of ['Alerts', 'Settings', 'Help', 'More']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(1)
  }
  for (const name of ['Action log', 'Pricing']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
  const help = page.getByRole('button', { name: 'Help', exact: true })
  await expect(help).toHaveAttribute('aria-pressed', 'false')
  await help.click()
  await expect(help).toHaveAttribute('aria-pressed', 'true')

  const more = page.getByRole('button', { name: 'More', exact: true })
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  const menu = page.locator('#header-more-menu')
  await expect(menu.getByRole('button', { name: /^Action log/ })).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()

  // Model rates opens the per-token rates and closes the menu; More stays lit while it shows.
  await more.click()
  await menu.getByRole('button', { name: /^Model rates/ }).click()
  await expect(menu).toHaveCount(0)
  await expect(more).toHaveClass(/active/)
})

/**
 * "Make a suggestion" (App.tsx's MoreMenu, URL from media/src/suggest.ts) sits under More in the
 * same icon group and opens TraceRoost Cloud's public /suggest page in a new browser tab — carrying
 * only from=core and a "core <version> · <tab>" context, never workspace paths or prompts.
 */
test('suggestion link opens the public /suggest page with a context free of user data', async ({ page, context }) => {
  await context.route('https://stage.traceroost.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>suggest</title>' }))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  const more = page.getByRole('button', { name: 'More', exact: true })
  await more.click()
  const suggest = page.getByRole('link', { name: /^Make a suggestion/ })
  await expect(suggest).toHaveCount(1)
  // Same icon group as Help: More is in the right-hand header container.
  const group = page.locator('.tabs > div').filter({ has: page.getByRole('button', { name: 'Help', exact: true }) })
  await expect(group.getByRole('link', { name: /^Make a suggestion/ })).toHaveCount(1)
  await expect(suggest).toHaveAttribute('target', '_blank')

  const [popup] = await Promise.all([page.waitForEvent('popup'), suggest.click()])
  const url = new URL(popup.url())
  expect(`${url.origin}${url.pathname}`).toBe('https://stage.traceroost.com/suggest')
  expect([...url.searchParams.keys()]).toEqual(['from', 'context'])
  expect(url.searchParams.get('from')).toBe('core')
  expect(url.searchParams.get('context')).toBe('core UX fixture · Traces')

  // The context follows the active tab, and still carries nothing from the fixture traces.
  await page.getByRole('button', { name: 'Help', exact: true }).click()
  await more.click()
  const href = new URL((await suggest.getAttribute('href'))!)
  expect(href.searchParams.get('context')).toBe('core UX fixture · Help')
  expect(href.search).not.toMatch(/fixtures|Task|ux-/)
})

/**
 * The live-sidebar toggle next to the wordmark (App.tsx's SidebarToggleButton) is a panel-left
 * icon that carries a green dot only while an agent trace is in progress (last activity inside
 * the sidebar's 45s Active window). Its name and pressed state follow the sidebar.
 */
test('live sidebar toggle is a labeled panel icon with a dot only while a trace is live', async ({ page }) => {
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  const toggle = page.locator('.sidebar-toggle-btn')
  await expect(toggle).toHaveCount(1)
  await expect(toggle.locator('svg')).toHaveCount(1)

  // Newest trace ended an hour ago: no dot.
  const stale = { ...sessions[1], startTime: new Date(Date.now() - 3_600_000).toISOString(), durationMs: 60_000 }
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), [stale])
  await expect(toggle.locator('.live-dot')).toHaveCount(0)
  await expect(toggle).not.toHaveAttribute('title', /working now/)

  // A trace running right now: the dot appears and the tooltip says so.
  const live = { ...sessions[0], startTime: new Date(Date.now() - 5_000).toISOString(), durationMs: 5_000 }
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), [live, stale])
  await expect(toggle.locator('.live-dot')).toHaveCount(1)
  await expect(toggle).toHaveAttribute('title', /an agent is working now/)

  const wasOpen = (await toggle.getAttribute('aria-pressed')) === 'true'
  await expect(toggle).toHaveAccessibleName(wasOpen ? 'Hide live trace activity' : 'Show live trace activity')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', String(!wasOpen))
  await expect(toggle).toHaveAccessibleName(wasOpen ? 'Show live trace activity' : 'Hide live trace activity')
})
