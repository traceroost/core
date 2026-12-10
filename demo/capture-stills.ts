#!/usr/bin/env node
/**
 * Still screenshots of one trace in depth (its Waterfall and Flow), in light and dark, for
 * TraceRoost Cloud's home page (cloud/public/marketing/core-*.png). Same isolated, synthetic
 * setup as the README GIF (demo/scratch-instance.ts: scratch HOME, auto-config off, the petstore
 * `story` replayed against a scratch git repo), but the replay runs to completion first and the
 * browser then takes 2x stills instead of recording a tour.
 *
 * Prerequisites:
 *   npx playwright install chromium   (one-time)
 *
 * Usage:
 *   pnpm run demo:stills                          # writes media/stills/*.png (gitignored)
 *   pnpm run demo:stills -- --list                # print the traces in table order, take nothing
 *   pnpm run demo:stills -- --trace "checkout"    # expand the first row whose text matches (case-insensitive)
 *   pnpm run demo:stills -- --out-dir ../cloud/public/marketing
 *
 * The default trace is chosen for its shape rather than its position: the story's chapters land
 * in a fixed order, so a text match keeps the same trace across runs. Pick one with several LLM
 * calls, file reads and an edit, so the Waterfall reads as a deep dive and not a single bar.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { startReplay, startScratchInstance, type ScratchInstance } from './scratch-instance'

const args = process.argv.slice(2)
function flag(name: string, fallback: string): string {
  const i = args.indexOf('--' + name)
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback
}
function hasFlag(name: string): boolean { return args.includes('--' + name) }

const LIST     = hasFlag('list')
const HEADED   = hasFlag('headed')
const TRACE    = flag('trace', 'claude-sonnet.*inventory service')
const OUT_DIR  = path.resolve(flag('out-dir', path.join(__dirname, '..', 'media', 'stills')))
const PREFIX   = flag('prefix', 'core-')
const EDITION  = flag('edition', 'core') as 'core' | 'full'
// Wide enough that the Overview's ten stat cards sit on one row and nothing reaches the panel's
// clipped right edge (at 1100 the cards wrapped and lost their right border). Cloud's home page
// shows it a little under 1:1.
const WIDTH    = parseInt(flag('width', '1200'), 10)
const SCALE    = 2
const UI_PORT   = parseInt(flag('ui-port', '13010'), 10)
const OTLP_PORT = parseInt(flag('otlp-port', '14328'), 10)

/** The detail sections to capture, by tab name (Sessions.tsx navBtn labels carry a count).
 *  `endAt` ends the picture at the bottom of the first element it matches inside the detail, for
 *  a section too long to show whole: the Overview's numbers, signals and first insight (with its
 *  "why it fired" steps) are the deep dive; the insights after it repeat the pattern. Flow and
 *  Files were tried (2026-12-09) and left out: for one trace the Flow graph is mostly empty space,
 *  and Files is a two-row table. */
const SECTIONS: Array<{ id: string; name: RegExp; endAt?: string }> = [
  { id: 'overview',  name: /^Overview$/, endAt: '.insight-card' },
  { id: 'waterfall', name: /^Waterfall/ },
]

function log(msg: string) { process.stdout.write(`\x1b[36m[demo:stills]\x1b[0m ${msg}\n`) }
function err(msg: string) { process.stderr.write(`\x1b[31m[demo:stills]\x1b[0m ${msg}\n`) }

type Page = import('playwright').Page

async function openTraces(page: Page, inst: ScratchInstance): Promise<void> {
  await page.goto(`http://localhost:${inst.uiPort}/?token=${inst.token}`)
  await page.locator('button[data-tab="sessions"]').click().catch(() => {})
  await page.locator('#sessions-content table tbody tr').first().waitFor({ state: 'visible', timeout: 20_000 })
}

async function main() {
  let chromium: import('playwright').BrowserType
  try {
    chromium = (await import('playwright')).chromium
  } catch {
    err('playwright is not installed. Run: npx playwright install chromium')
    process.exit(1)
  }

  let inst: ScratchInstance
  try {
    inst = await startScratchInstance({ edition: EDITION, uiPort: UI_PORT, otlpPort: OTLP_PORT, prefix: 'traceroost-stills-', log })
  } catch (e) {
    err(String(e instanceof Error ? e.message : e))
    process.exit(1)
  }

  let exitCode = 0
  let browser: import('playwright').Browser | undefined
  try {
    // Launched before the replay, so a missing browser fails in seconds, not after it.
    browser = await chromium.launch({ headless: !HEADED })
    log('Replaying the petstore story to completion…')
    const { done } = startReplay(inst, {
      speed: 8,
      scenario: 'story',
      // The Repo column and the detail header name a repo by its last two path segments, so a
      // fixed parent keeps the scratch directory's random suffix out of the picture.
      demoRepo: path.join(inst.root, 'petstore', 'pethaven'),
      spreadDays: 9,
    }, log)
    await done
    // Outcomes resolve on the dashboard's own poll once the sessions are past the active grace.
    await new Promise(r => setTimeout(r, 4000))

    for (const theme of ['light', 'dark'] as const) {
        const context = await browser.newContext({
          // Tall, so the whole expanded trace fits without scrolling: an element screenshot of a
          // sticky row that has to scroll into view comes out offset.
          viewport: { width: WIDTH, height: 2400 },
          deviceScaleFactor: SCALE,
          colorScheme: theme,
          reducedMotion: 'reduce',
        })
        // media/src/state.ts's THEME_STORAGE_KEY, set before the app's anti-flash script runs.
        await context.addInitScript(t => {
          try { localStorage.setItem('traceroost-theme', t) } catch { /* ignore */ }
        }, theme)
        const page = await context.newPage()
        await openTraces(page, inst)

        const rows = page.locator('#sessions-content table tbody tr')
        if (LIST) {
          const texts = await rows.allInnerTexts()
          texts.forEach((t, i) => log(`${String(i).padStart(2)}  ${t.replace(/\s+/g, ' ').slice(0, 140)}`))
          await context.close()
          break
        }

        const row = rows.filter({ hasText: new RegExp(TRACE, 'i') }).first()
        if (!(await row.isVisible().catch(() => false))) throw new Error(`no trace row matches --trace "${TRACE}"; run with --list`)
        await row.getByRole('button', { name: 'Expand trace' }).click()
        const tablist = page.getByRole('tablist', { name: 'Trace detail' })
        await tablist.waitFor({ state: 'visible', timeout: 10_000 })
        // The expanded row's own header (repo, model, cost) and its detail panel: the row above
        // the detail <tr> plus the detail itself.
        const detail = tablist.locator('xpath=ancestor::tr[1]')

        for (const s of SECTIONS) {
          await tablist.getByRole('tab', { name: s.name }).click()
          await page.waitForTimeout(800)
          const rowBox = await row.boundingBox()
          const detailBox = await detail.boundingBox()
          if (!rowBox || !detailBox) throw new Error(`${s.id}: the expanded trace did not render`)
          const endBox = s.endAt ? await detail.locator(s.endAt).first().boundingBox() : null
          if (s.endAt && !endBox) throw new Error(`${s.id}: no ${s.endAt} in the expanded trace`)
          // A little of the detail's own padding below the last element kept.
          const bottom = endBox ? endBox.y + endBox.height + 12 : detailBox.y + detailBox.height
          // Clipped to the row's own width, not the viewport's, so the page gutter stays out.
          const clip = {
            x: rowBox.x,
            y: rowBox.y,
            width: rowBox.width,
            height: bottom - rowBox.y,
          }
          fs.mkdirSync(OUT_DIR, { recursive: true })
          const file = path.join(OUT_DIR, `${PREFIX}${s.id}-${theme}.png`)
          await page.screenshot({ path: file, clip, animations: 'disabled' })
          log(`Wrote ${file}  ${Math.round(clip.width)}x${Math.round(clip.height)} @${SCALE}x`)
        }
        await context.close()
    }
  } catch (e) {
    exitCode = 1
    err(String(e instanceof Error ? e.message : e))
  } finally {
    await browser?.close()
    await inst.stop()
  }
  process.exit(exitCode)
}

main().catch(e => {
  err(String(e))
  process.exit(1)
})
