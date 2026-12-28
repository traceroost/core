import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * A Claude prompt suggestion folded into the turn it follows (src/claudeBackgroundCalls.ts) is a
 * BG row in the turn's waterfall; Copilot's untyped background child spans (no tokens) stay out.
 */
test('a folded background call is a BG row; a background span without tokens is not drawn', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const start = Date.now() - 3_600_000
  const at = (s: number) => new Date(start + s * 1000).toISOString()
  const timeline = [
    { type: 'llm', spanId: 'l0', label: 'claude-opus-5-5', model: 'claude-opus-5-5', inputTokens: 100_510, outputTokens: 200, cacheReadTokens: 100_000, durationMs: 9_000, isError: false, timestamp: at(0) },
    { type: 'background', spanId: 'b-untyped', label: 'copilotLanguageModelWrapper', durationMs: 50, isError: false, timestamp: at(5) },
    { type: 'background', spanId: 'b0', label: 'Prompt suggestion', model: 'claude-opus-5-5', inputTokens: 254_994, outputTokens: 16, cacheReadTokens: 253_821, cacheCreateTokens: 667, durationMs: 887, isError: false, timestamp: at(10) },
  ]
  const sess = { ...sessions[0], source: 'claude_code', startTime: at(0), durationMs: 11_000, timeline }
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate(({ sess, timeline }) => {
    window.postMessage({ type: 'update', sessionSummary: { sessions: [sess] } }, '*')
    window.postMessage({ type: 'sessionDetail', sessionId: sess.sessionId, timeline }, '*')
  }, { sess, timeline })
  await page.locator('#sessions-content .trace-expand').first().click()
  await page.getByRole('tab', { name: /^Waterfall/ }).click()
  const rows = page.locator('#sessions-content .waterfall .wf-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1).locator('.wf-type-badge')).toHaveText('BG')
  await expect(rows.nth(1)).toContainText('Prompt suggestion')
  expect(errors).toEqual([])
})
