import { test, expect, type Page } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * The Traces table names each agent on a tag (Sessions.tsx, .agent-tag) rather than a coloured
 * oval, marks only what's unusual about a trace after its start time (a log-file trace, a trace the
 * agent started), and lets the footer's Columns menu show, hide, reorder and reset its columns,
 * remembering the choice.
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

/** The header cells' names in order, without the sort arrows. */
async function headerNames(page: Page): Promise<string[]> {
  const texts = await page.locator('#sessions-content thead th').allTextContents()
  return texts.map(t => t.replace(/[↕▲▼]/g, '').trim()).filter(Boolean)
}

test('default columns lead with what steers optimization; Language and Changes start hidden', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The full default set needs a desktop-wide window: a narrower one leaves the least-needed
  // columns out (traceColumnsFit.spec.ts).
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  const names = await headerNames(page)
  // Repo and Out only show when the traces have repos to put in them, so check the order of the rest.
  expect(names.filter(n => !['Repo (ID)', 'Out', 'Limit'].includes(n))).toEqual([
    'Agent', 'Started', 'Prompt (ID)', 'Signals', 'Est Cost', 'Tokens', 'Turns', 'Duration', 'Model',
  ])
  expect(names).not.toContain('Lang')
  expect(names).not.toContain('Changes')

  // Number columns are right-aligned, header and cells alike.
  const head = page.locator('#sessions-content thead th')
  for (const name of ['Est Cost', 'Tokens', 'Turns', 'Duration']) {
    await expect(head.filter({ hasText: name })).toHaveCSS('text-align', 'right')
  }
  const firstRow = page.locator('#sessions-content tbody tr.trace-row').first()
  const tokensIndex = names.indexOf('Tokens') + 2 // the marker and chevron cells come first
  await expect(firstRow.locator(':scope > td').nth(tokensIndex)).toHaveCSS('text-align', 'right')
  expect(errors, 'browser errors').toEqual([])
})

test('the Columns menu adds, removes, reorders and resets columns, and remembers them', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The full default set needs a desktop-wide window: a narrower one leaves the least-needed
  // columns out (traceColumnsFit.spec.ts).
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  const head = page.locator('#sessions-content thead th')

  // The menu opens from the icon in the table's top-left header cell.
  const button = page.locator('#sessions-content thead .tr-columns-button')
  await expect(button).toHaveAttribute('aria-label', 'Columns')
  await button.click()
  const menu = page.locator('.tr-columns-popover')
  await expect(menu.getByRole('checkbox', { name: 'Prompt column' })).toBeDisabled()
  await menu.getByRole('checkbox', { name: 'Language column' }).check()
  await menu.getByRole('checkbox', { name: 'Model column' }).uncheck()
  await expect(head.filter({ hasText: 'Lang' })).toHaveCount(1)
  await expect(head.filter({ hasText: 'Model' })).toHaveCount(0)
  await expect(button).toHaveAttribute('aria-label', 'Columns (custom)')

  // Tokens two places up (past Limit, which has nothing to show here) puts it before Est Cost.
  await menu.getByRole('button', { name: 'Move Tokens up' }).click()
  await menu.getByRole('button', { name: 'Move Tokens up' }).click()
  let names = await headerNames(page)
  expect(names.indexOf('Tokens')).toBeLessThan(names.indexOf('Est Cost'))
  // Every row has one cell per header, so the expanded detail still spans the whole table.
  const cells = await page.locator('#sessions-content tbody tr.trace-row').first().locator(':scope > td').count()
  expect(cells).toBe(await head.count())
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await page.reload()
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  names = await headerNames(page)
  expect(names).toContain('Lang')
  expect(names).not.toContain('Model')
  expect(names.indexOf('Tokens')).toBeLessThan(names.indexOf('Est Cost'))

  // Right-clicking any header opens the same menu, with Reset to default at its top.
  await page.locator('#sessions-content thead th').filter({ hasText: 'Signals' }).click({ button: 'right' })
  await page.getByRole('button', { name: 'Reset to default' }).click()
  await expect(button).toHaveAttribute('aria-label', 'Columns')
  names = await headerNames(page)
  expect(names).not.toContain('Lang')
  expect(names).toContain('Model')
  expect(names.indexOf('Est Cost')).toBeLessThan(names.indexOf('Tokens'))
  await expect(page.getByRole('button', { name: 'Reset to default' })).toBeDisabled()
  expect(errors, 'browser errors').toEqual([])
})

test('dragging a header edge resizes its column; the width is kept and Reset clears it', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The full default set needs a desktop-wide window: a narrower one leaves the least-needed
  // columns out (traceColumnsFit.spec.ts).
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  const modelHead = page.locator('#sessions-content thead th').filter({ hasText: 'Model' })
  const width = () => modelHead.evaluate((el) => (el as HTMLElement).offsetWidth)
  const before = await width()

  // From the keyboard: the handle is a splitter, and the right arrow widens by 10px.
  const handle = page.getByRole('separator', { name: 'Resize Model column' })
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(width).toBe(before + 20)

  // With a mouse (desktop only): drag the edge 60px further.
  if (!testInfo.project.name.startsWith('mobile')) {
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2, { steps: 3 })
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 3 })
    await page.mouse.up()
    await expect.poll(width).toBe(before + 80)
  }
  const resized = await width()

  await page.reload()
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  await expect.poll(width).toBe(resized)
  await expect(page.locator('.tr-columns-button')).toHaveAttribute('aria-label', 'Columns (custom)')

  // Double-click puts this column's default back; Reset to default would too.
  await page.getByRole('separator', { name: 'Resize Model column' }).dblclick()
  await expect.poll(width).toBe(before)
  await expect(page.locator('.tr-columns-button')).toHaveAttribute('aria-label', 'Columns')
  expect(errors, 'browser errors').toEqual([])
})

test('dragging a header onto another moves its column there', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith('mobile'), 'drag and drop with a mouse')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await load(page, sessions.slice(0, 6))
  const head = page.locator('#sessions-content thead th')
  // Model onto the left half of Signals: it lands just before Signals.
  const target = head.filter({ hasText: 'Signals' })
  const box = (await target.boundingBox())!
  await head.filter({ hasText: 'Model' }).dragTo(target, { targetPosition: { x: 4, y: box.height / 2 } })
  const names = await headerNames(page)
  expect(names.indexOf('Model')).toBe(names.indexOf('Signals') - 1)
  await expect(page.locator('.tr-columns-button')).toHaveAttribute('aria-label', 'Columns (custom)')
  expect(errors, 'browser errors').toEqual([])
})
