import { test, expect } from '@playwright/test'
import { sessions } from './fixtures'

/**
 * Advisor → Instruction files → Skills (media/src/tabs/Skills.tsx) and the unused-skills action
 * in Recommendations (media/src/costSavingActions.ts), from Claude Code cards that carry `skills`
 * (src/claudeSkills.ts). Cards of other agents carry none and are left out of the counts.
 */
const listed = [
  { name: 'deploy', scope: 'project', descriptionTokens: 120 },
  { name: 'old-notes', scope: 'user', descriptionTokens: 900 },
  { name: 'vendor:docs', scope: 'plugin', descriptionTokens: 300 },
  { name: 'loop', scope: 'builtin', descriptionTokens: 200 },
]

function withSkills() {
  const now = Date.now()
  return sessions.map((s, i) => ({
    ...s,
    source: 'claude_code',
    startTime: new Date(now - (i % 20) * 3_600_000).toISOString(),
    skills: i % 8 === 7 ? undefined : {
      available: listed,
      descriptionTokens: listed.reduce((n, a) => n + a.descriptionTokens, 0),
      loads: i % 4 === 0 ? [{ name: 'deploy', timestamp: '', tokens: 2400, scope: 'project' }] : [],
    },
  }))
}

test('the Skills section lists every skill, and an unused own skill becomes a recommendation', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate((sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'), withSkills())
  await page.locator('.tabs').getByRole('button', { name: 'Advisor', exact: true }).click()

  const action = page.locator('[data-save-money]').getByText('1 skill never loaded in 30 days')
  await expect(action).toBeVisible()
  await expect(page.locator('[data-save-money]')).toContainText('old-notes.')

  await page.locator('.view-nav-rail [data-view=instructions]').click()
  const section = page.locator('[data-skills]')
  await expect(section).toBeVisible()
  const rows = section.locator('tbody tr')
  await expect(rows).toHaveCount(4)
  // Most loaded first; the developer's own unused skill is flagged, a plugin's is not.
  await expect(rows.first()).toContainText('deploy')
  await expect(section.locator('tr', { hasText: 'old-notes' })).toContainText('never loaded')
  await expect(section.locator('tr', { hasText: 'vendor:docs' })).not.toContainText('never loaded')
  // 56 of the 64 fixture traces report skills.
  await expect(section).toContainText('median over 56 Claude Code traces')
  await section.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `test-results/ux/skills-${info.project.name}.png`, fullPage: true })
  expect(errors).toEqual([])
})
