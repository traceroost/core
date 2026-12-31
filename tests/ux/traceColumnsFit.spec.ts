import { test, expect, type Page } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * A window narrower than the Traces table's columns leaves out the least-needed ones
 * (traceColumns.ts's COLUMN_GIVE_WAY) instead of scrolling sideways, names them in the Columns menu,
 * and brings them back when it's wider; nothing is saved. Below the table's narrowest width (900px)
 * it scrolls sideways with every chosen column there and Prompt pinned at the left edge. Runs once (desktop-light): it sets its own
 * window sizes.
 */
async function load(page: Page) {
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), sessions.slice(0, 6))
  await expect(page.locator('#sessions-content tbody tr.trace-row').first()).toBeVisible()
}

async function headerNames(page: Page): Promise<string[]> {
  const texts = await page.locator('#sessions-content thead th').allTextContents()
  return texts.map(t => t.replace(/[↕▲▼]/g, '').trim()).filter(Boolean)
}

test('a narrower window leaves out the least-needed columns, and a wider one brings them back', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-light', 'sets its own window sizes')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await load(page)
  expect(await headerNames(page)).toContain('Repo (ID)')
  expect(await headerNames(page)).toContain('Model')

  await page.setViewportSize({ width: 1100, height: 900 })
  await expect.poll(() => headerNames(page)).not.toContain('Repo (ID)')
  const names = await headerNames(page)
  for (const kept of ['Agent', 'Prompt (ID)', 'Signals', 'Est Cost']) expect(names).toContain(kept)
  // The table fits: nothing to scroll sideways.
  const overflow = await page.evaluate(() => {
    const region = document.querySelector('#sessions-content [role=region]') as HTMLElement
    const table = region.querySelector('table') as HTMLElement
    return table.getBoundingClientRect().width - region.clientWidth
  })
  expect(overflow).toBeLessThanOrEqual(1)

  // The menu still has Repo ticked, and says why it isn't showing.
  await page.locator('#sessions-content thead .tr-columns-button').click()
  const menu = page.locator('.tr-columns-popover')
  await expect(menu.getByRole('checkbox', { name: 'Repo column' })).toBeChecked()
  await expect(menu.locator('[data-column=repo]')).toContainText('no room at this width')
  await expect(page.locator('#sessions-content thead .tr-columns-button')).toHaveAttribute('aria-label', 'Columns')
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(() => headerNames(page)).toContain('Repo (ID)')
  expect(errors, 'browser errors').toEqual([])
})

test('below the table\'s narrowest width Prompt stays pinned while the rest scrolls sideways', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-light', 'sets its own window size')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 600, height: 800 })
  await load(page)
  const panel = page.locator('.panel.active')
  expect(await panel.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  // Every chosen column is still there, a scroll away.
  expect(await headerNames(page)).toContain('Repo (ID)')
  await panel.evaluate(el => { el.scrollLeft = 400 })
  await page.waitForTimeout(100)
  const geo = await page.evaluate(() => {
    const panel = document.querySelector('.panel.active') as HTMLElement
    const heads = [...document.querySelectorAll('#sessions-content thead th')] as HTMLElement[]
    const find = (label: string) => heads.find(h => h.textContent?.includes(label))!.getBoundingClientRect()
    const cell = document.querySelector('#sessions-content tbody tr.trace-row td[style*="sticky"]') as HTMLElement
    return {
      panelLeft: panel.getBoundingClientRect().left,
      prompt: find('Prompt').left,
      agentRight: find('Agent').right,
      cell: cell.getBoundingClientRect().left,
    }
  })
  expect(geo.prompt, JSON.stringify(geo)).toBeGreaterThanOrEqual(geo.panelLeft - 1)
  expect(geo.prompt, JSON.stringify(geo)).toBeLessThanOrEqual(geo.panelLeft + 24)
  expect(Math.abs(geo.cell - geo.prompt), JSON.stringify(geo)).toBeLessThanOrEqual(1)
  expect(geo.agentRight, JSON.stringify(geo)).toBeLessThanOrEqual(geo.panelLeft + 1)
  expect(errors, 'browser errors').toEqual([])
})
