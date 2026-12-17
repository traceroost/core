import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * Signal evidence in a trace's waterfall (Sessions.tsx, marksUnprompted): before a signal is
 * picked, only the steps behind a critical signal carry a dot. A milder one (here, context growth
 * and a warning-level repeat) stays in the chip strip, lights its steps once picked, and an opened
 * row still lists every signal it is part of.
 */
function trace() {
  const start = Date.now() - 2 * 3_600_000
  const at = (s: number) => new Date(start + s * 1000).toISOString()
  // Eight model calls whose context grows from 10k to 60k tokens, with a tool call after each.
  const timeline = Array.from({ length: 8 }, (_, k) => [
    { type: 'llm', spanId: `l${k}`, label: 'claude-sonnet', model: 'claude-sonnet', inputTokens: 10_000 + k * 7_000, outputTokens: 400, cacheReadTokens: 0, durationMs: 8_000, isError: false, timestamp: at(k * 30) },
    { type: 'tool', spanId: `t${k}`, label: 'Edit', durationMs: 4_000, isError: false, timestamp: at(k * 30 + 10) },
  ]).flat()
  const loopSignals = [
    {
      type: 'edit_revert_cycle', severity: 'critical', evidence: 'An edit undone twice', count: 2, examples: [],
      patternName: 'Edit-revert cycle', action: 'Stop and re-read the file.', trigger: 'Two edits were undone.',
      steps: [
        { index: 3, spanId: 't1', label: 'Edit', note: 'undoes the earlier edit', role: 'trigger' },
        { index: 7, spanId: 't3', label: 'Edit', note: 'undoes it again', role: 'trigger' },
      ],
    },
    {
      type: 'exact_tool_repeat', severity: 'warning', evidence: 'Same call three times', count: 3, examples: [],
      patternName: 'Exact tool repeat', action: 'Use the result you have.', trigger: 'The same call ran 3 times.',
      steps: [
        { index: 9, spanId: 't4', label: 'Edit', note: 'occurrence 1 of 3', role: 'trigger' },
        { index: 11, spanId: 't5', label: 'Edit', note: 'occurrence 2 of 3', role: 'trigger' },
        { index: 13, spanId: 't6', label: 'Edit', note: 'occurrence 3 of 3', role: 'trigger' },
      ],
    },
  ]
  const sess = { ...sessions[0], source: 'claude_code', startTime: at(0), durationMs: 250_000, totalLlmCalls: 8, totalToolCalls: 8, inputTokens: 280_000, timeline, loopSignals }
  return { sess, timeline }
}

test('the waterfall dots only the critical signal; milder ones light up when picked', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  const { sess, timeline } = trace()
  await page.evaluate(({ sess, timeline }) => {
    window.postMessage({ type: 'update', sessionSummary: { sessions: [sess] } }, '*')
    window.postMessage({ type: 'sessionDetail', sessionId: sess.sessionId, timeline }, '*')
  }, { sess, timeline })

  await page.locator('#sessions-content .trace-expand').first().click()
  await page.getByRole('tab', { name: /^Waterfall/ }).click()
  const waterfall = page.locator('#sessions-content .waterfall').first()
  await expect(waterfall.locator('.wf-row')).toHaveCount(16)

  // Several signals in the strip, the critical one first.
  const chips = page.locator('.wf-ev-chip')
  expect(await chips.count()).toBeGreaterThanOrEqual(3)
  await expect(chips.first()).toContainText('Edit-revert')
  await expect(page.locator('.wf-ev-chip', { hasText: /Context grew/ })).toHaveCount(1)

  // Only the critical signal's two steps carry a dot, and only its two ticks are on the track.
  await expect(waterfall.locator('.wf-row .wf-ev-dots')).toHaveCount(2)
  await expect(waterfall.locator('.wf-ev-tick')).toHaveCount(2)
  await expect(page.locator('.wf-ev-hint')).toContainText('critical signals')
  await page.locator('.wf-ev-panel').first().screenshot({ path: `test-results/ux/waterfall-evidence-bar-${info.project.name}.png` })
  await waterfall.screenshot({ path: `test-results/ux/waterfall-evidence-${info.project.name}.png` })

  // An undotted row still lists the warning it is part of when opened.
  await waterfall.locator('.wf-row').nth(9).click()
  await expect(page.locator('.sw-step-signal', { hasText: 'occurrence 1 of 3' })).toBeVisible()
  await waterfall.locator('.wf-row').nth(9).click()

  // Picking the milder signal lights its steps.
  await page.locator('.wf-ev-chip', { hasText: /Context grew/ }).click()
  expect(await waterfall.locator('.wf-row.wf-ev-focused').count()).toBeGreaterThan(0)
  expect(errors).toEqual([])
})
