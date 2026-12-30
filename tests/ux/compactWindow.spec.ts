import { test, expect, type Page } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * The desktop app's Window Size › Compact (desktop/src/windowBounds.ts's WINDOW_SIZES, 480 by 800)
 * and its smallest window (MIN_SIZE, 400 by 440): a narrow window with a mouse, not a phone. Every
 * tab and view has to fit across with nothing pushing the page sideways, and the header's
 * Settings and Help stay on screen. Runs once (desktop-light): the size is set here.
 */
const SIZES = [
  { width: 480, height: 800 },
  { width: 400, height: 440 },
]
const ANALYTICS = ['cost', 'output', 'efficiency', 'agents']
const ADVISOR = ['recommendations', 'instructions', 'results']

async function load(page: Page) {
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'), sessions)
  await page.locator('#sessions-content tbody tr').first().waitFor()
}

async function sideways(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

async function onScreen(page: Page, name: string) {
  const box = await page.locator('.tabs').getByRole('button', { name, exact: true }).boundingBox()
  expect(box, `${name} button`).not.toBeNull()
  const width = page.viewportSize()!.width
  expect(box!.x + box!.width, `${name} button is on screen`).toBeLessThanOrEqual(width)
}

for (const size of SIZES) {
  test(`every tab fits a ${size.width} by ${size.height} window`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-light', 'sets its own window size')
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.setViewportSize(size)
    await load(page)

    expect(await sideways(page), 'Traces').toBeLessThanOrEqual(0)
    await onScreen(page, 'Settings')
    await onScreen(page, 'Help')

    const views: [string, string, string[]][] = [
      ['Analytics', 'Analytics views', ANALYTICS],
      ['Advisor', 'Advisor views', ADVISOR],
    ]
    for (const [tab, rail, ids] of views) {
      await page.locator('.tabs').getByRole('button', { name: tab, exact: true }).click()
      for (const id of ids) {
        await page.getByRole('navigation', { name: rail }).locator(`[data-view=${id}]`).click()
        await expect(page.locator(`[data-view-panel]`)).toHaveCount(1)
        expect(await sideways(page), `${tab} › ${id}`).toBeLessThanOrEqual(0)
      }
    }

    // Settings opens as a drawer over the page (and Help may too): check it, then close it so the
    // next button can be pressed.
    for (const name of ['Settings', 'Help']) {
      await page.locator('.tabs').getByRole('button', { name, exact: true }).click()
      await page.waitForTimeout(150)
      expect(await sideways(page), name).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
      await expect(page.locator('[role=dialog][aria-modal=true]:not([aria-hidden=true])')).toHaveCount(0)
    }

    await page.screenshot({ path: testInfo.outputPath(`compact-${size.width}.png`), fullPage: true })
    expect(errors, 'browser errors').toEqual([])
  })
}
