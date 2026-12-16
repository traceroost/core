import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * Partial capture (src/captureGaps.ts, media/src/captureGaps.ts): a trace whose record is damaged
 * or cut short gets a "P" badge in the Traces table, a note in its detail, and the Capture filter.
 * A trace with only unfinished steps that was active minutes ago is still running: no badge.
 */
function withGaps() {
  const now = Date.now()
  return sessions.map((s, i) => ({
    ...s,
    source: 'claude_code',
    // Newest first: row 0 ended two minutes ago, the rest an hour apart before it.
    startTime: new Date(now - 2 * 60_000 - (s.durationMs ?? 0) - i * 3_600_000).toISOString(),
    captureGaps:
      i === 0 ? [{ code: 'unfinished_steps', count: 1 }] :                              // still running
      i === 1 ? [{ code: 'unfinished_steps', count: 2 }] :                              // stopped mid-step
      i === 2 ? [{ code: 'unreadable_lines', count: 3 }, { code: 'missing_usage', count: 1 }] :
      undefined,
  }))
}

test('a partially captured trace is marked in the Traces table and explained in its detail', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  const data = withGaps()
  await page.evaluate((sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'), data)

  const badges = page.locator('#sessions-content [aria-label^="Partial capture"]')
  await expect(badges).toHaveCount(2)
  await expect(badges.first()).toBeVisible()
  // The badge sits inside the first column, not clipped by it.
  const box = await badges.first().boundingBox()
  const cell = await badges.first().locator('xpath=ancestor::td[1]').boundingBox()
  expect(box && cell && box.x + box.width <= cell.x + cell.width).toBeTruthy()

  await page.locator('#sessions-content table').first().screenshot({ path: `test-results/ux/partial-capture-table-${info.project.name}.png` })

  // The column's header names the badges, so P is explained where it appears.
  const header = page.getByRole('button', { name: /Agent \/ Start \/ Indicators/ })
  await header.hover()
  const tip = page.locator('.metric-tooltip')
  await expect(tip).toContainText('P = partial capture')
  await page.screenshot({ path: `test-results/ux/partial-capture-header-${info.project.name}.png`, clip: { x: 0, y: 0, width: 700, height: 320 } })
  await page.mouse.move(0, 0)

  // The detail of the trace that stopped mid-step.
  await badges.first().locator('xpath=ancestor::tr[1]').locator('.trace-expand').click()
  const note = page.getByRole('note').filter({ hasText: 'Partial capture' })
  await expect(note).toContainText('2 steps started and never finished')
  await note.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `test-results/ux/partial-capture-detail-${info.project.name}.png` })
  expect(errors).toEqual([])
})
