import { test, expect, type Page } from '@playwright/test'
import { sessions as base } from './fixtures'

/**
 * Every link from another tab into Traces opens what it names, wherever it sits in the table.
 * Each test puts its trace on the table's last page: a link that set the focus but left the table
 * on page 1 shipped once (Analytics' Top 10), and the older tests here all linked to a trace that
 * happened to be on page 1. All of these go through openTrace / showTraces (media/src/state.ts);
 * src/test/media/traceLinks.test.ts fails if a tab opens Traces any other way. The context-growth
 * chart (a canvas) and Plan limits' trace links use the same helpers and are covered there.
 */

// ux-63 is the oldest fixture trace, so it sits on the last page of the Traces table.
const TARGET = 'ux-63'
const TARGET_PROMPT = 'Task 63 '
// Alerts only look at the newest 25 traces, so their target is ux-24: page 2 at 20 to a page (the smallest fixed size).
const ALERT_TARGET = 'ux-24'
const ALERT_PROMPT = 'Task 24 '

async function load(page: Page, sessions: typeof base, opts: { prompt?: string; pageSize?: number } = {}) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  if (opts.pageSize) {
    await page.addInitScript((n) => { try { localStorage.setItem('traceroost-sessions-page-size', String(n)) } catch { /* none */ } }, opts.pageSize)
  }
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'), sessions)
  await page.locator('#sessions-content tbody tr').first().waitFor()
  // The target really is past the first page before any link is followed.
  await expect(page.locator('#sessions-content tr.trace-row', { hasText: opts.prompt ?? TARGET_PROMPT })).toHaveCount(0)
  return errors
}

/** Traces is showing, with exactly one trace open: the target, past page 1. */
async function expectTargetOpen(page: Page, errors: string[], prompt = TARGET_PROMPT) {
  await expect(page.locator('.tabs').getByRole('button', { name: 'Traces', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#sessions-content button.trace-expand[aria-expanded="true"]')).toHaveCount(1)
  const open = page.locator('#sessions-content tr.trace-row', { has: page.locator('button.trace-expand[aria-expanded="true"]') })
  await expect(open).toContainText(prompt)
  await expect(open).toBeInViewport()
  await expect(page.getByRole('spinbutton', { name: 'Jump to page' }).first()).not.toHaveValue('1')
  expect(errors, 'browser errors').toEqual([])
}

async function openEfficiency(page: Page) {
  await page.locator('.tabs').getByRole('button', { name: 'Analytics', exact: true }).click()
  await page.getByRole('navigation', { name: 'Analytics views' }).locator('[data-view=efficiency]').click()
  await page.locator('#analytics-efficiency-map svg').waitFor()
}

// The target is by far the costliest trace, so it leads the Top 10 and sits top-right on the map.
const costliest = base.map((s) => (s.sessionId === TARGET ? { ...s, inputTokens: 5_000_000, totalLlmCalls: 40 } : { ...s, totalLlmCalls: 2 }))
// The target trips Error Spike, a per-trace alert with a "View trace →" link.
const failing = base.map((s) => (s.sessionId === ALERT_TARGET ? { ...s, errors: 12 } : s))

test('Analytics › Top 10 traces: a start time opens that trace', async ({ page }) => {
  const errors = await load(page, costliest)
  await openEfficiency(page)
  const row = page.locator(`#analytics-efficiency-map tbody tr[data-trace-row="trace-63"]`)
  await expect(row).toContainText(TARGET_PROMPT)
  await row.locator('button.link-btn').click()
  await expectTargetOpen(page, errors)
})

test('Analytics › Cost vs back-and-forth: a dot opens that trace', async ({ page }) => {
  const errors = await load(page, costliest)
  await openEfficiency(page)
  await page.locator('#analytics-efficiency-map circle[data-trace-dot="trace-63"]').click({ force: true })
  await expectTargetOpen(page, errors)
})

test('Alerts panel › Active: View trace opens that trace', async ({ page }) => {
  const errors = await load(page, failing, { prompt: ALERT_PROMPT, pageSize: 20 })
  await page.locator('.tabs-icons').getByRole('button', { name: /^Alerts/ }).click()
  const panel = page.getByRole('dialog', { name: 'Alerts' })
  await panel.getByRole('list', { name: 'Triggered alerts' }).getByRole('button', { name: 'View trace →' }).first().click()
  await expect(panel).toBeHidden()
  await expectTargetOpen(page, errors, ALERT_PROMPT)
})

test('Alerts panel › Configure: a triggered alert’s View trace opens that trace', async ({ page }) => {
  const errors = await load(page, failing, { prompt: ALERT_PROMPT, pageSize: 20 })
  await page.locator('.tabs-icons').getByRole('button', { name: /^Alerts/ }).click()
  const panel = page.getByRole('dialog', { name: 'Alerts' })
  await panel.getByRole('tab', { name: 'Configure' }).click()
  await panel.getByRole('button', { name: 'View trace →' }).first().click()
  await expect(panel).toBeHidden()
  await expectTargetOpen(page, errors, ALERT_PROMPT)
})

test('Advisor › a suggestion’s View traces shows just its traces, from page 1', async ({ page }) => {
  const WS = '/fixtures/core'
  const repoSessions = base.map((s) => ({ ...s, workspace: WS, filesRead: ['src/hotModule.ts'] }))
  const errors = await load(page, repoSessions)
  // Start deep in the table: the evidence view must not open on an empty page 3.
  await page.getByRole('button', { name: 'Next ›' }).first().click()
  await page.getByRole('button', { name: 'Next ›' }).first().click()
  await page.evaluate(({ sessions, ws }) => window.postMessage({ type: 'update', sessionSummary: { sessions }, currentWorkspace: ws }, '*'), { sessions: repoSessions, ws: WS })
  await page.locator('.tabs').getByRole('button', { name: 'Advisor', exact: true }).click()
  await page.evaluate(() => window.postMessage({
    type: 'instructionFiles',
    files: [{ agent: 'claude_code', label: 'Claude Code', relativePath: 'CLAUDE.md', exists: false, content: '' }],
  }, '*'))
  const card = page.locator('[data-suggestion-id]').filter({ hasText: 'Add hotModule.ts to instruction file' }).first()
  await card.getByRole('button', { name: 'View traces ↗' }).click()

  await expect(page.locator('.tabs').getByRole('button', { name: 'Traces', exact: true })).toHaveAttribute('aria-current', 'page')
  const banner = page.getByText(/^Showing \d+ traces? from instruction suggestion$/)
  await expect(banner).toBeVisible()
  const shown = Number((await banner.innerText()).match(/\d+/)![0])
  await expect(page.locator('#sessions-content tr.trace-row')).not.toHaveCount(0)
  expect(await page.locator('#sessions-content tr.trace-row').count()).toBeLessThanOrEqual(shown)
  await expect(page.getByRole('spinbutton', { name: 'Jump to page' }).first()).toHaveValue('1')
  expect(errors, 'browser errors').toEqual([])
})
