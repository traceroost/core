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

test('expanded trace: last reply, errors, conversation, cost split and files read', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const t0 = Date.now() - 60_000
  const at = (s: number) => new Date(t0 + s * 1000).toISOString()
  const step = (type: string, label: string, s: number, extra: Record<string, unknown> = {}) => ({
    type, spanId: `${label}-${s}`, label, durationMs: 1000, isError: false, timestamp: at(s), ...extra,
  })
  const timeline = [
    step('llm', 'claude-sonnet-4', 0, { inputTokens: 4000, outputTokens: 300, responseText: 'Reading the config first.' }),
    step('tool', 'Bash', 2, { isError: true, errorMessage: 'npm test exited with code 1: 3 failing' }),
    step('llm', 'claude-sonnet-4', 4, { inputTokens: 5000, outputTokens: 400, responseText: 'Fixed the parser; all tests pass now.' }),
  ]
  const list = baseSessions.map((s, i) => {
    if (i === 0) return {
      ...s, source: 'claude_code', model: 'claude-sonnet-4', startTime: at(0), durationMs: 6000, errors: 1,
      inputTokens: 9000, outputTokens: 700, cacheReadTokens: 3000, conversationId: 'conv-a',
      filesRead: ['src/config.ts', 'src/parser.ts'], filesChanged: ['src/parser.ts'], timeline,
    }
    if (i === 1) return { ...s, conversationId: 'conv-a', userRequest: 'Earlier prompt in the same conversation' }
    return s
  })
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((s) => window.postMessage({ type: 'update', sessionSummary: { sessions: s } }, '*'), list)
  await page.locator('#sessions-content tbody tr.trace-row').first().waitFor()
  await page.getByRole('button', { name: 'Expand trace', exact: true }).first().click()
  const detail = page.locator('#sessions-content tbody tr', { has: page.getByRole('tablist', { name: 'Trace detail' }) }).first()

  // The agent's last reply, not its first.
  await expect(detail.getByText("Agent's last reply")).toBeVisible()
  await expect(detail.getByText('Fixed the parser; all tests pass now.')).toBeVisible()

  // The error's message, with a link to its step.
  const errs = detail.getByTestId('trace-errors')
  await expect(errs).toContainText('Errors (1)')
  await expect(errs).toContainText('npm test exited with code 1')

  // Where the cost went, behind More numbers.
  await detail.getByRole('button', { name: 'More numbers' }).click()
  const split = detail.getByTestId('trace-cost-split')
  for (const label of ['New input', 'Cache reads', 'Output']) await expect(split).toContainText(label)

  // The conversation it belongs to.
  const conv = detail.getByTestId('trace-conversation')
  await expect(conv).toContainText('part 2 of 2')
  await expect(conv.getByRole('button', { name: 'Previous prompt' })).toBeVisible()
  await expect(conv.getByRole('button', { name: 'Next prompt' })).toHaveCount(0)

  // Files read but not changed, on the Files tab.
  await detail.getByRole('tab', { name: /^Files/ }).click()
  await expect(detail.getByTestId('trace-files-read')).toContainText('Read, not changed (1)')
  await expect(detail.getByTestId('trace-files-read')).toContainText('src/config.ts')

  // An error's step link opens the waterfall.
  await detail.getByRole('tab', { name: 'Overview' }).click()
  await errs.getByRole('button', { name: /^Step \d+$/ }).click()
  await expect(detail.getByRole('tab', { name: /^Waterfall/ })).toHaveAttribute('aria-selected', 'true')

  // Previous prompt opens the earlier trace.
  await detail.getByRole('tab', { name: 'Overview' }).click()
  await detail.getByTestId('trace-conversation').getByRole('button', { name: 'Previous prompt' }).click()
  await expect(page.getByTestId('trace-conversation').filter({ hasText: 'part 1 of 2' })).toBeVisible()

  expect(errors, 'browser errors').toEqual([])
})
