import { test, expect, type Page } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * The Traces table names each agent on a tag (Sessions.tsx, .agent-tag) rather than a coloured
 * oval, marks only what's unusual about a trace after its start time (a log-file trace, a trace the
 * agent started), and shows seven columns by default. Model, Language, Changes, Turns, Duration and
 * Tokens come back from the footer's Columns menu, which remembers the choice.
 */
async function load(page: Page, list: unknown[]) {
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), list)
}

test('agent tags carry the agent name; the Started cell marks only the exceptions', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 4))
  const rows = page.locator('#sessions-content tbody tr.trace-row')
  await expect(rows).toHaveCount(4)

  // Newest first: Copilot (OTel, typed by a person), Claude (log, sub-task), Codex (OTel, API call).
  await expect(rows.locator('.agent-tag')).toHaveText(['Copilot', 'Claude', 'Codex', 'OpenCode'])
  await expect(rows.nth(0).locator('.trace-marker, .trace-marker-icon')).toHaveCount(0)
  await expect(rows.nth(1).locator('.trace-marker')).toHaveText('Log')
  await expect(rows.nth(1).getByRole('img', { name: /^Started by the agent/ })).toHaveCount(1)
  await expect(rows.nth(2).locator('.trace-marker')).toHaveCount(0)
  await expect(rows.nth(2).getByRole('img', { name: /^Started by the agent/ })).toHaveCount(1)

  // Gemini CLI's tag uses the short name and keeps the full one on hover.
  await load(page, [{ ...sessions[0], source: 'gemini' }])
  const gemini = page.locator('#sessions-content tbody tr.trace-row .agent-tag')
  await expect(gemini).toHaveText('Gemini')
  await expect(gemini).toHaveAttribute('title', 'Gemini CLI')
  expect(errors, 'browser errors').toEqual([])
})

test('seven columns by default; the Columns menu adds the rest and remembers them', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  const head = page.locator('#sessions-content thead th')
  for (const name of ['Agent', 'Started', 'Prompt (ID)', 'Signals', 'Est Cost']) {
    await expect(head.filter({ hasText: name })).toHaveCount(1)
  }
  for (const name of ['Model', 'Lang', 'Changes', 'Turns', 'Duration', 'Tokens']) {
    await expect(head.filter({ hasText: new RegExp(`^${name}`) })).toHaveCount(0)
  }

  const menu = page.locator('.tr-columns-menu')
  await menu.locator('summary').click()
  await menu.getByRole('checkbox', { name: 'Tokens' }).check()
  await expect(head.filter({ hasText: /^Tokens/ })).toHaveCount(1)
  await expect(menu.locator('summary')).toHaveText('Columns (+1)')
  // Every row has one cell per header, so the expanded detail still spans the whole table.
  const cells = await page.locator('#sessions-content tbody tr.trace-row').first().locator(':scope > td').count()
  expect(cells).toBe(await head.count())
  await page.keyboard.press('Escape')
  await expect(menu).not.toHaveAttribute('open', /.*/)

  await page.reload()
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  await expect(page.locator('#sessions-content thead th').filter({ hasText: /^Tokens/ })).toHaveCount(1)
  expect(errors, 'browser errors').toEqual([])
})
