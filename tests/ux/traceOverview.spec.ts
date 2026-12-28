import { test, expect } from '@playwright/test'
import { sessions as baseSessions } from './fixtures'

/**
 * The expanded trace's Overview (Sessions.tsx, SessionDetail): the prompt, a few key numbers, one
 * "What to look at" list where each loop signal is a single compact card, and the rest of the
 * numbers behind "More numbers". Turns, tool calls and changed files are the counts on their own
 * tabs, so they aren't repeated as tiles.
 */

const sig = (type: string, severity: 'warning' | 'critical', patternName: string) => ({
  type, severity, patternName, evidence: `${patternName} evidence`, count: 2, examples: [],
  action: `Do something about ${patternName}.`, trigger: `${patternName} trigger`,
})

const sessions = baseSessions.map((s, i) => i !== 0 ? s : {
  ...s,
  loopSignals: [
    sig('runaway_steps', 'critical', 'Ambiguous Success'),
    sig('context_flooding_risk', 'warning', 'Context Flooding Risk'),
    sig('token_runaway', 'warning', 'Context Runaway'),
    sig('file_reread', 'warning', 'Redundant Context Reload'),
  ],
})

test('expanded trace: key numbers, one card per signal, the rest on request', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), sessions)
  await page.locator('#sessions-content tbody tr.trace-row').first().waitFor()
  await page.getByRole('button', { name: 'Expand trace', exact: true }).first().click()
  const detail = page.locator('#sessions-content tbody tr', { has: page.getByRole('tablist', { name: 'Trace detail' }) })
  await expect(detail).toBeVisible()

  const numbers = detail.getByTestId('trace-key-numbers')
  await expect(numbers).toContainText('Est. cost')
  await expect(numbers).toContainText('Duration')
  await expect(numbers).not.toContainText('Turns')
  await expect(numbers).not.toContainText('Tool calls')

  // Each signal is one card, the worst first; three show until "Show N more".
  await expect(detail.getByText(/^What to look at \(\d+\)$/)).toBeVisible()
  const cards = detail.locator('.insight-card.compact')
  await expect(cards).toHaveCount(3)
  await expect(cards.first()).toContainText('Ambiguous Success')
  await expect(detail.getByText('Ambiguous Success', { exact: true })).toHaveCount(0)
  await detail.getByRole('button', { name: /^Show \d+ more$/ }).click()
  expect(await cards.count()).toBeGreaterThan(3)

  // The why and the evidence open on Details.
  await expect(cards.first().getByText('Why it fired')).toHaveCount(0)
  await cards.first().getByRole('button', { name: 'Details' }).click()
  await expect(cards.first().getByText('Why it fired')).toBeVisible()

  // Tokens, cache and the rest wait behind "More numbers".
  await expect(detail.getByText('Input tokens')).toHaveCount(0)
  await detail.getByRole('button', { name: 'More numbers' }).click()
  await expect(detail.getByText('Input tokens')).toBeVisible()
  await expect(detail.getByText('Cache hit')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('trace-overview.png'), fullPage: true })

  expect(errors, 'browser errors').toEqual([])
})
