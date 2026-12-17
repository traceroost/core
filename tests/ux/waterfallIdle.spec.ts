import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * A trace left open overnight (media/src/waterfallAxis.ts): ten minutes of work, twenty hours of
 * nothing, ten more minutes. The idle night is one narrow hatched band, labelled with its length,
 * and the steps on either side get the width instead of being squeezed against the edges.
 */
const MIN = 60_000
const HOUR = 60 * MIN

function overnight() {
  const start = Date.now() - 21 * HOUR
  const at = (ms: number) => new Date(start + ms).toISOString()
  const entry = (i: number, offset: number, durationMs: number, type: 'llm' | 'tool') => ({
    type, spanId: `s${i}`, label: type === 'llm' ? 'claude-sonnet' : 'Bash', model: 'claude-sonnet',
    inputTokens: 1200, outputTokens: 300, durationMs, isError: false, timestamp: at(offset),
  })
  const timeline = [
    entry(0, 0, 40_000, 'llm'), entry(1, 45_000, 90_000, 'tool'), entry(2, 2.5 * MIN, 60_000, 'llm'),
    entry(3, 4 * MIN, 3 * MIN, 'tool'), entry(4, 7.5 * MIN, 2 * MIN, 'llm'),
    entry(5, 20 * HOUR, 70_000, 'llm'), entry(6, 20 * HOUR + 1.5 * MIN, 4 * MIN, 'tool'), entry(7, 20 * HOUR + 6 * MIN, 3.5 * MIN, 'llm'),
  ]
  const sess = { ...sessions[0], source: 'claude_code', startTime: at(0), durationMs: 20 * HOUR + 10 * MIN, totalLlmCalls: 4, totalToolCalls: 4, timeline }
  return { sess, timeline }
}

test('a trace left open overnight: the idle stretch is one band and the steps fill the width', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  const { sess, timeline } = overnight()
  await page.evaluate(({ sess, timeline }) => {
    window.postMessage({ type: 'update', sessionSummary: { sessions: [sess] } }, '*')
    window.postMessage({ type: 'sessionDetail', sessionId: sess.sessionId, timeline }, '*')
  }, { sess, timeline })

  await page.locator('#sessions-content .trace-expand').first().click()
  await page.getByRole('tab', { name: /^Waterfall/ }).click()
  const waterfall = page.locator('#sessions-content .waterfall').first()
  await expect(waterfall.locator('.wf-row')).toHaveCount(8)

  // One band per row, and its label in the ruler.
  await expect(waterfall.locator('.wf-row .wf-gap')).toHaveCount(8)
  await expect(waterfall.locator('.wf-gap-label')).toHaveText('19.8h')

  // The longest step before the night gets real width (it was a sliver under 0.3% on a linear axis).
  const area = await waterfall.locator('.wf-row .wf-bar-area').nth(3).boundingBox()
  const bar = await waterfall.locator('.wf-row .wf-bar').nth(3).boundingBox()
  expect(area && bar && bar.width / area.width > 0.1).toBeTruthy()

  await waterfall.screenshot({ path: `test-results/ux/waterfall-idle-${info.project.name}.png` })
  expect(errors).toEqual([])
})
