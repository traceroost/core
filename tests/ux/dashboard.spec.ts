import { test, expect, type Page } from '@playwright/test'
import { formatTraceIdHash } from '../../media/src/hash'
import { sessions } from './fixtures'

/** Prompt, Language, Repo, Outcome, Source and From sit in the filter bar's Filters popover
 *  (App.tsx's FiltersControl). */
async function openFilters(page: Page) {
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible()
  // Focus moving in means the popover is ready for keys (Escape).
  await expect(page.getByRole('button', { name: 'Close filters' })).toBeFocused()
}
async function closeFilters(page: Page) {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCount(0)
}

/**
 * Exercises the shipped dashboard bundle (media/src/dashboard.tsx) against synthetic fixture
 * data, in a real browser, across four viewport/theme combinations (playwright.config.ts's
 * `projects`) — no standalone server, log readers, agent configuration, or account access. Ported
 * from the former tests/ux/evaluate.mjs into a normal Playwright test so each project gets its
 * own isolated run, retries, and an HTML report instead of one script that aborts on the first
 * failed assertion.
 */

test('renders, searches, filters, and sorts traces without layout jitter or overflow', async (
  { page },
  testInfo,
) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate(
    (sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'),
    sessions,
  )
  await page.locator('#sessions-content tbody tr').first().waitFor()

  // The Traces tab search field (#tr-filter-prompt, in the Filters popover) matches prompt text, the raw Trace ID, and
  // the normalized display hash shown/copied from a trace's expanded detail — a pasted value
  // from any of those three should find the trace (media/src/state.ts, hash.ts). Runs before the
  // geometry watch below: collapsing to a single matching row is a legitimate, large reflow (not
  // animation jitter) that the stationary-elements check isn't meant to catch.
  const searchInput = () => page.getByPlaceholder('Text or Trace ID')
  await openFilters(page)
  await searchInput().fill('Task 01')
  await expect(page.locator('#sessions-content tbody tr')).toHaveCount(1)

  await searchInput().fill('trace-63')
  await expect(page.locator('#sessions-content tbody tr')).toHaveCount(1)

  await searchInput().fill(formatTraceIdHash('trace-63'))
  await expect(page.locator('#sessions-content tbody tr')).toHaveCount(1)

  await searchInput().fill('no-matching-trace')
  await expect(page.locator('#sessions-content tbody')).toContainText(/No traces match/)

  await searchInput().fill('')
  await closeFilters(page)
  await page.locator('#sessions-content tbody tr').first().waitFor()
  await page.screenshot({
    path: testInfo.outputPath('traces.png'),
    fullPage: true,
  })

  // Sample every animation frame, including transient movement, not just final state.
  // .trace-pagination is deliberately excluded: it sits in normal flow below the trace table, so
  // its y-position tracks the table's height, which itself tracks the filtered row count — the
  // filter/repo/time-range interactions below legitimately shrink or grow that count, and that's
  // reflow, not jank. Everything else here sits above/beside the variable content and must stay
  // put regardless of how many rows are filtered in or out.
  // .tr-trailing-controls (Clear Filters and search status, at the end of .time-range-bar) is excluded
  // too: a "Refreshing" spinner mounts/unmounts right before it while the 24h/All time-range
  // buttons below are in flight, nudging it sideways on narrow (flex-wrap) viewports — expected
  // reflow from a real, momentary loading state, not jank.
  // .tr-time-popover (the Time control's own preset/custom-range popover, App.tsx's
  // TimeRangeMenu) is excluded for the same reason: it only exists while a user has it open, and
  // this test opens it to click "24h"/"All" below — real, expected motion, not jank. The
  // popover's own fixed-width trigger (.time-range-bar summary) is still tracked, since that one
  // really must stay put regardless of which range is selected. The same goes for the Filters
  // popover (.tr-filters-popover) and its fixed-width trigger (.tr-filters-btn); the active-filter
  // chips after it come and go with the filters, so they aren't tracked either.
  // Prompt's header (.tr-pinned) is sticky at the left edge: on a narrow window a sort click
  // scrolls the table sideways and it stays put on screen, which in the content coordinates
  // measured here reads as movement, so it isn't tracked either.
  await page.evaluate(() => {
    const elements = [
      ...document.querySelectorAll(
        '.tabs, .time-range-bar, #sessions-content th, .time-range-bar summary, .time-range-bar button',
      ),
    ].filter((el) => !el.closest('.tr-trailing-controls') && !el.closest('.tr-time-popover') && !el.closest('.tr-filters-popover') && !el.closest('.tr-filter-chip') && !el.classList.contains('tr-pinned'))
    function rect(el: Element) {
      const box = el.getBoundingClientRect().toJSON()
      // User-initiated scrolling to reach offscreen controls is intentional. Compare content
      // coordinates; resizing/reflow still fails this check.
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        box.x += parent.scrollLeft
        box.y += parent.scrollTop
      }
      return box
    }
    const initial = elements.map(rect)
    ;(window as any).uxGeometry = { max: 0, frames: 0, running: true, missing: 0 }
    function frame() {
      const geometry = (window as any).uxGeometry
      elements.forEach((el, i) => {
        if (!el.isConnected) {
          geometry.missing++
          return
        }
        const r = rect(el)
        for (const key of ['x', 'y', 'width', 'height'] as const)
          geometry.max = Math.max(geometry.max, Math.abs((r as any)[key] - (initial[i] as any)[key]))
      })
      geometry.frames++
      if (geometry.running) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })

  // Existing accessible surfaces, so this also reproduces failures on the original code.
  await page.locator('#sessions-content th').filter({ hasText: 'Est Cost' }).getByRole('button').click()
  await page.waitForTimeout(100)
  await page.locator('#sessions-content th').filter({ hasText: 'Est Cost' }).getByRole('button').click()
  await page.waitForTimeout(100)
  await expect(page.locator('th[aria-sort=ascending]')).toHaveCount(1)

  for (const name of ['Claude', 'Codex', 'All']) {
    await page
      .locator('.time-range-bar')
      .getByRole('button', { name, exact: true })
      .last()
      .click()
    await page.waitForTimeout(100)
  }
  await openFilters(page)
  for (const title of [
    'Log-file traces only',
    'Show all data sources',
    'Agent-spawned sub-tasks and non-interactive claude -p calls',
  ]) {
    await page.getByTitle(title, { exact: true }).click()
    await page.waitForTimeout(100)
  }
  // "Show all traces" also titles the Outcome filter's own All pill, so scope to the last match —
  // the From/initiator row's All pill, reset here after the toggle above.
  await page.getByTitle('Show all traces', { exact: true }).last().click()
  await page.waitForTimeout(100)

  // The project/workspace filter is now a freeform "Repo" input (matchesRepoQuery,
  // media/src/state.ts), not a <select> — it falls back to a plain path substring match here
  // since these fixtures have no resolvable repoInfo.
  await page.getByLabel('Repo', { exact: true }).fill('cloud')
  await page.waitForTimeout(100)
  await expect(page.locator('#sessions-content tbody tr').first()).toBeVisible()

  await page.getByLabel('Repo', { exact: true }).fill('')
  await closeFilters(page)

  // Time presets moved into a popover (TimeRangeMenu, App.tsx) so a custom range never widens the
  // filter bar — open its <summary> trigger before each preset click, since choosing one closes
  // the popover again (mirrors a real user's click-to-pick gesture).
  for (const label of ['24h', 'All']) {
    await page.locator('.time-range-bar summary').click()
    await page
      .locator('.time-range-bar')
      .getByRole('button', { name: label, exact: true })
      .first()
      .click()
    await page.waitForTimeout(400)
  }

  await page.evaluate(
    (sessions) =>
      window.postMessage(
        {
          type: 'update',
          sessionSummary: { sessions: sessions.map((s) => ({ ...s, inputTokens: s.inputTokens * 1000 })) },
        },
        '*',
      ),
    sessions,
  )
  await page.waitForTimeout(100)

  const geometry = await page.evaluate(() => {
    const g = (window as any).uxGeometry
    g.running = false
    return g as { max: number; frames: number; missing: number }
  })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)

  const tabs: string[] = []
  for (const label of ['Analytics', 'Advisor', 'Traces']) {
    await page.locator('.tabs').getByRole('button', { name: label, exact: true }).click()
    await page.waitForTimeout(100)
    await page.screenshot({
      path: testInfo.outputPath(`${label.toLowerCase()}.png`),
      fullPage: true,
    })
    tabs.push(label)
  }

  await page.getByRole('button', { name: 'Expand trace', exact: true }).first().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Collapse trace', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Collapse trace', exact: true }).press('Enter')

  await testInfo.attach('result', {
    body: JSON.stringify({ mode: testInfo.project.name, geometry, overflow, errors, tabs }, null, 2),
    contentType: 'application/json',
  })

  expect(overflow, 'document overflow').toBe(false)
  expect(errors, 'browser errors').toEqual([])
  expect(geometry.missing, 'stationary elements were removed').toBe(0)
  expect(geometry.frames).toBeGreaterThan(2)
  expect(geometry.max, `${geometry.max}px jitter`).toBeLessThanOrEqual(1)
})

test('Export opens from the Traces table footer; Import from Settings or a file dropped on the page', async (
  { page },
  testInfo,
) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.evaluate(
    (sessions) => window.postMessage({ type: 'update', sessionSummary: { sessions } }, '*'),
    sessions,
  )
  await page.locator('#sessions-content tbody tr').first().waitFor()

  // Neither is a tab any more.
  for (const label of ['Export', 'Import']) {
    await expect(page.locator('.tabs').getByRole('button', { name: label, exact: true })).toHaveCount(0)
  }

  // Export: the filtered set, Redacted by default.
  await page.getByRole('button', { name: 'Export…', exact: true }).click()
  const exportDialog = page.getByRole('dialog', { name: 'Export traces' })
  await expect(exportDialog).toBeVisible()
  await expect(exportDialog.getByRole('radio', { name: /^Redacted/ })).toBeChecked()
  await expect(exportDialog.getByRole('button', { name: `Export ${sessions.length} traces` })).toBeEnabled()
  await page.waitForTimeout(300)  // the drawer's 0.2s slide-in
  await page.screenshot({ path: testInfo.outputPath('export-drawer.png') })
  await page.keyboard.press('Escape')
  await expect(exportDialog).toBeHidden()

  // Import from Settings.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Import traces…', exact: true }).click()
  const importDialog = page.getByRole('dialog', { name: 'Import traces' })
  await expect(importDialog).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden()
  await page.waitForTimeout(300)  // the drawer's 0.2s slide-in
  await page.screenshot({ path: testInfo.outputPath('import-drawer.png') })
  await page.keyboard.press('Escape')
  await expect(importDialog).toBeHidden()

  // A JSON export dropped on the Traces table opens Import on its preview.
  const file = JSON.stringify([
    { sessionId: 'dropped-1', source: 'claude_code', startTime: '2026-10-01T10:00:00.000Z' },
    { sessionId: 'dropped-2', source: 'codex', startTime: '2026-10-02T10:00:00.000Z' },
  ])
  const dataTransfer = await page.evaluateHandle((text) => {
    const dt = new DataTransfer()
    dt.items.add(new File([text], 'export_sessions_test.json', { type: 'application/json' }))
    return dt
  }, file)
  const table = page.locator('#sessions-content')
  await table.dispatchEvent('dragenter', { dataTransfer })
  await expect(page.locator('.file-drop-overlay')).toBeVisible()
  await table.dispatchEvent('drop', { dataTransfer })
  await expect(page.locator('.file-drop-overlay')).toHaveCount(0)
  await expect(importDialog).toBeVisible()
  await expect(importDialog.getByText('export_sessions_test.json')).toBeVisible()
  await expect(importDialog.getByRole('button', { name: 'Import 2 traces' })).toBeVisible()
  await page.waitForTimeout(300)  // the drawer's 0.2s slide-in
  await page.screenshot({ path: testInfo.outputPath('import-dropped.png') })

  expect(errors, 'browser errors').toEqual([])
})
