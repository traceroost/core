#!/usr/bin/env node
/**
 * Regenerates media/demo.gif from synthetic fixture data on a fully isolated, scratch
 * instance — no real telemetry, and none of the real machine's agent config is touched —
 * then uploads it to static.traceroost.com (the traceroost/static repo) as demo.<hash>.gif and
 * points README.md's image at that URL, and the GitHub org profile's too (traceroost/.github,
 * profile/README.md: what github.com/traceroost shows), committed there directly. Everything on static.traceroost.com is immutable: a
 * new recording is a new content-hashed name, never an overwrite.
 *
 * Prerequisites:
 *   npx playwright install chromium   (one-time)
 *   ffmpeg on PATH                    (brew install ffmpeg / apt install ffmpeg)
 *   aws + pulumi on PATH, logged in   (only for the upload; skip it with --no-upload)
 *   gh on PATH, logged in             (only for the org profile; skip it with --no-org-profile)
 *
 * Usage:
 *   pnpm run demo:gif                       # writes media/demo.gif, uploads it, updates README.md (refuses to overwrite)
 *   pnpm run demo:gif -- --no-upload        # local file only; README.md and the org profile untouched
 *   pnpm run demo:gif -- --no-org-profile   # upload and update README.md, but leave the org profile alone
 *   pnpm run demo:gif -- --max-mb 4         # size budget (default 4.9, GitHub's limit is 5) — drops more near-duplicate frames to fit
 *   pnpm run demo:gif -- --out /tmp/x.gif   # write elsewhere instead, for review first
 *   pnpm run demo:gif -- --force            # overwrite media/demo.gif without asking
 *   pnpm run demo:gif -- --dry-run          # run the tour, skip recording — for tuning pauses
 *   pnpm run demo:gif -- --speed 2          # faster tour -> shorter capture
 *   pnpm run demo:gif -- --headed           # show the browser while it records (debugging)
 *   pnpm run demo:gif -- --theme light      # capture in light mode instead of the dark default
 *   pnpm run demo:gif -- --edition full     # record the full edition (default: core, what releases ship)
 *   pnpm run demo:gif -- --no-outcomes      # skip the scratch git repo — no Outcome column/chart data
 *   pnpm run demo:gif -- --cut home --no-upload --out x.gif   # the short tour for Cloud's home page (never uploaded)
 *   pnpm run demo:gif -- --cut home --still "a.png|Caption|3000" --still-label "TraceRoost Cloud"
 *   pnpm run demo:gif -- --cut install --no-upload --out x.gif   # the install page's loop (never uploaded)
 *                                           # ...with stills held after the tour, each with its caption
 *
 * Two cuts of one recording pipeline:
 *   readme (default): the long tour (demo/tour.ts runTour), every tab and view, for the GitHub
 *     README, the Marketplace and Open VSX listings and the org profile. About 40s. Uploaded to
 *     static.traceroost.com unless --no-upload.
 *   home: a short tour (demo/tour.ts HOME_STOPS) of the few things the product does for you, in
 *     the order Cloud's home page argues them, plus any --still frames after it (Cloud passes its
 *     own marketing shots: this repo can't render Cloud). About 15s before stills. Always local:
 *     Cloud commits the file (cloud's `pnpm gif:home`).
 *   install: what you see once it's running, for Cloud's /install page (demo/tour.ts
 *     runInstallTour): sessions arriving live, then one opened to its Overview and Waterfall.
 *     About 13s, 860 wide. Always local, like home.
 *
 * Both cuts caption every stop in a bar under the dashboard and draw a pointer that moves to each
 * control before it's clicked (demo/overlay.ts), since a viewer otherwise sees views change with
 * nothing to say why. Both are recorded as lossless 2x frames (demo/screencast.ts) and scaled down,
 * so text stays sharp. On Linux, where the dashboard's -apple-system/system-ui stack would fall
 * back to DejaVu, the browser is pointed at Inter when it's installed. TRACEROOST_CHROMIUM names a
 * Chromium binary to use instead of Playwright's own.
 *
 * Safety, and why it's structured this way: the standalone server this spawns is started
 * with TRACEROOST_NO_AUTOCONFIG=1 (the real off-switch) AND with HOME/DATA_DIR pointed at a scratch temp directory this
 * script creates and deletes (a second, independent layer — if a future change ever adds
 * an auto-config call site that forgets to check the env var, it still can't reach the
 * real ~/.claude, ~/.codex, or VS Code Copilot config, because "home" itself is fake for
 * the whole lifetime of this process).
 */

import { spawnSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { runHomeTour, runInstallTour, runTour, waitForDemoTrace } from './tour'
import { startReplay, startScratchInstance, type ScratchInstance } from './scratch-instance'
import { CAPTION_HEIGHT, ensureOverlay, installOverlay, recordedStage } from './overlay'
import { ScreencastRecorder } from './screencast'

// ── CLI ──────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2)
function flag(name: string, fallback: string): string {
  const i = args.indexOf('--' + name)
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback
}
function hasFlag(name: string): boolean { return args.includes('--' + name) }

function flags(name: string): string[] {
  const out: string[] = []
  args.forEach((a, i) => { if (a === '--' + name && args[i + 1]) out.push(args[i + 1]) })
  return out
}

const CUT = flag('cut', 'readme') as 'readme' | 'home' | 'install'
if (CUT !== 'readme' && CUT !== 'home' && CUT !== 'install') {
  process.stderr.write(`--cut must be "readme", "home" or "install", got "${CUT}"\n`)
  process.exit(1)
}
const HOME = CUT === 'home'
const INSTALL = CUT === 'install'

const DRY_RUN  = hasFlag('dry-run')
const FORCE    = hasFlag('force')
const HEADED   = hasFlag('headed')
const SPEED    = parseFloat(flag('speed', '1')) || 1
const SCENARIO = flag('scenario', 'story')
// Dates the story's 10 chapters across this many days (replay.ts --spread-days), so Analytics'
// two over-time charts have a run of daily bars to draw instead of the single bar every session
// landing in one hour gives them. 9 puts a chapter on each of the last 10 days. --spread-days 0
// restores the old all-today behaviour.
const SPREAD_DAYS = Math.max(0, parseFloat(flag('spread-days', '9')) || 0)
// How much faster the replay runs than the tour watching it. The two used to share --speed, which
// meant the story was still less than half sent when the tour reached Analytics, so the charts it
// recorded were half-drawn — with --spread-days that shows as five of the ten daily bars. At 2x
// the story has essentially landed by then, while the Traces stop earlier in the tour still
// catches sessions arriving live. --replay-speed 1 restores the old lockstep.
const REPLAY_SPEED_MULT = Math.max(0.1, parseFloat(flag('replay-speed', '2')) || 2)
const AGENTS   = flag('agents', '')
const THEME    = flag('theme', 'dark') as 'dark' | 'light'
if (THEME !== 'dark' && THEME !== 'light') {
  err(`--theme must be "dark" or "light", got "${THEME}"`)
  process.exit(1)
}
const EDITION  = flag('edition', 'core') as 'core' | 'full'
if (EDITION !== 'core' && EDITION !== 'full') {
  err(`--edition must be "core" or "full", got "${EDITION}"`)
  process.exit(1)
}
// On by default: the replay seeds a scratch git repo so Claude/Codex sessions get real merged /
// committed / uncommitted outcomes (demo/replay.ts --demo-repo), backdated past the dashboard's
// 2-minute active-session grace window so they resolve while the tour is still recording.
const OUTCOMES = !hasFlag('no-outcomes')
const OUT      = path.resolve(flag('out', path.join(__dirname, '..', 'media', `${CUT === 'readme' ? 'demo' : CUT + '-tour'}.gif`)))
// Only the README cut is published from here; the other cuts are committed to Cloud by Cloud.
const UPLOAD   = !DRY_RUN && CUT === 'readme' && !hasFlag('no-upload')

// --still "<png>|<caption>|<ms>", repeatable: pictures held after the tour, framed on the same
// background with their caption in the same bar. --still-label names them in a small header.
interface Still { file: string; caption: string; ms: number }
const STILLS: Still[] = flags('still').map(spec => {
  const [file, caption = '', ms = '3000'] = spec.split('|')
  const abs = path.resolve(file)
  if (!fs.existsSync(abs)) {
    process.stderr.write(`--still: no such file: ${abs}\n`)
    process.exit(1)
  }
  return { file: abs, caption, ms: parseInt(ms, 10) || 3000 }
})
const STILL_LABEL = flag('still-label', '')
const ORG_PROFILE = UPLOAD && !hasFlag('no-org-profile')
// GitHub serves README images through its camo proxy, which refuses anything over 5 MB
// ("Content length exceeded") — the GIF then just doesn't show on github.com, though the URL works.
const GITHUB_IMAGE_LIMIT_BYTES = 5 * 1024 * 1024
const MAX_BYTES = (parseFloat(flag('max-mb', '4.9')) || 4.9) * 1024 * 1024
if (MAX_BYTES > GITHUB_IMAGE_LIMIT_BYTES) {
  err(`--max-mb is over GitHub's 5 MB image limit, so the README GIF won't display on github.com`)
}

// Distinct from the default 4315/4318 on purpose — a real `pnpm run local` instance can
// stay running on the defaults the whole time this script runs, with no port fight.
const UI_PORT   = parseInt(flag('ui-port', '13000'), 10)
const OTLP_PORT = parseInt(flag('otlp-port', '14318'), 10)

// Matches the current media/demo.gif exactly (`sips -g pixelWidth -g pixelHeight`) —
// change deliberately, not by accident, since the README doesn't set an explicit
// width and the file's own pixel size is what renders.
// --height is the dashboard's own height; the caption bar (overlay.ts CAPTION_HEIGHT) is added
// under it, so the README GIF is 1000×692 now (the dashboard's 1000×646, plus the bar). The home
// cut is 1100 wide, the width Cloud's home page shows its hero shot at; the install cut 860, a
// little over the width of /install's column (712), so the dashboard is shown near 1:1.
const WIDTH  = parseInt(flag('width', HOME ? '1100' : INSTALL ? '860' : '1000'), 10)
const HEIGHT = parseInt(flag('height', HOME ? '640' : INSTALL ? '520' : '646'), 10)
const FRAME_HEIGHT = HEIGHT + CAPTION_HEIGHT
const FPS    = parseInt(flag('fps', '10'), 10)
// Frames are taken at this device pixel ratio and scaled down to WIDTH: sharper text than a 1x
// capture, at no cost to the GIF's size.
const SCALE  = Math.max(1, parseFloat(flag('scale', '2')) || 2)

// Each step drops more near-duplicate frames (mpdecimate); the frames that remain are held
// longer, so the tour's timing is unchanged and only the smoothness of motion degrades. The
// tour spends most of its time paused on a view, so the first step alone removes most
// frames. The encoder tries each step in order and keeps the first result under --max-mb.
const DECIMATE_LADDER = [
  'mpdecimate',
  'mpdecimate=hi=64*24:lo=64*8:frac=0.5',
  'mpdecimate=hi=64*48:lo=64*16:frac=0.5',
]

// traceroost/static's Pulumi stack; its outputs name the bucket to upload to and its public URL.
const STATIC_STACK = 'admin-traceroost-com/traceroost-static-infra/prod'
const README       = path.join(__dirname, '..', 'README.md')
// Any earlier demo GIF link in the README, hashed or not — the one line this script rewrites.
const README_GIF_URL = /https:\/\/static\.traceroost\.com\/demo(\.[0-9a-f]+)?\.gif/
// The org profile github.com/traceroost shows: a separate repo, so the README commit doesn't reach it.
const ORG_PROFILE_REPO = 'traceroost/.github'
const ORG_PROFILE_PATH = 'profile/README.md'

function log(msg: string) { process.stdout.write(`\x1b[36m[demo:gif]\x1b[0m ${msg}\n`) }
function err(msg: string) { process.stderr.write(`\x1b[31m[demo:gif]\x1b[0m ${msg}\n`) }

// ── Preflight ────────────────────────────────────────────────────────────────

function haveFfmpeg(): boolean {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' })
  return r.error === undefined && r.status === 0
}

function haveCommand(cmd: string): boolean {
  const r = spawnSync(cmd, ['--version'], { stdio: 'ignore' })
  return r.error === undefined && r.status === 0
}

function staticStackOutput(key: string): string {
  const r = spawnSync('pulumi', ['stack', 'output', key, '--stack', STATIC_STACK], { encoding: 'utf8' })
  const value = r.stdout?.trim()
  if (r.status !== 0 || !value) {
    throw new Error(`could not read "${key}" from Pulumi stack ${STATIC_STACK}. Has \`pulumi up --stack prod\` been run in traceroost/static/infra?\n${r.stderr ?? ''}`)
  }
  return value
}

// Two-pass palette encode. stats_mode=diff builds the palette from the pixels that change
// between frames, and diff_mode=rectangle re-encodes only the changed rectangle of each
// frame, so a mostly static dashboard compresses well.
//
// The input is the screencast's concat list (lossless PNG frames, each with its own duration).
// No dithering: a dashboard is flat colour and text, which a 256-colour palette holds exactly, and
// ffmpeg's default error-diffusion dither sprinkles noise over every flat panel that changes from
// one frame to the next, which both looks grainy and stops the rectangle diff from shrinking.
function encodeGif(listPath: string, lastHold: number, scratchRoot: string, decimate: string): string {
  const palettePath = path.join(scratchRoot, 'palette.png')
  const input = ['-f', 'concat', '-safe', '0', '-i', listPath]
  const filters = `fps=${FPS},scale=${WIDTH}:-2:flags=lanczos,${decimate}`

  const pass1 = spawnSync('ffmpeg', ['-v', 'error', '-y', ...input, '-vf', `${filters},palettegen=stats_mode=diff:max_colors=256`, palettePath], { stdio: 'inherit' })
  if (pass1.status !== 0) throw new Error('ffmpeg palette generation failed')

  const gifPath = path.join(scratchRoot, 'demo.gif')
  const pass2 = spawnSync('ffmpeg', [
    '-v', 'error', '-y', ...input, '-i', palettePath,
    '-filter_complex', `${filters}[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle`,
    '-loop', '0',
    // The last frame's hold (the final view, or the last still) would otherwise be lost: nothing
    // comes after it to end it. See ScreencastRecorder.stop().
    '-final_delay', String(Math.max(10, Math.round(lastHold * 100))),
    gifPath,
  ], { stdio: 'inherit' })
  if (pass2.status !== 0) throw new Error('ffmpeg GIF conversion failed')

  // gifsicle's lossy LZW roughly halves a dashboard GIF with no visible change (2026-10: 5.7 MB →
  // 2.9 MB). Fetched with npx, so there's nothing to install; if it isn't available, ffmpeg's
  // file is used as is.
  const lossyPath = path.join(scratchRoot, 'demo.lossy.gif')
  const lossy = spawnSync('npx', ['--yes', 'gifsicle@7', '-O3', '--lossy=20', '-o', lossyPath, gifPath],
    { stdio: 'ignore', shell: process.platform === 'win32' })
  if (lossy.status === 0 && fs.existsSync(lossyPath) && fs.statSync(lossyPath).size < fs.statSync(gifPath).size) return lossyPath
  log('gifsicle unavailable; keeping the ffmpeg GIF uncompressed')
  return gifPath
}

// The GIF's last frame is held until the recording's end. mpdecimate drops the near-identical
// frames at the tail along with everything else it drops, and with nothing after the last frame
// it keeps, that frame is shown for only as long as the very last screencast frame was: the
// install loop's final 3.6s view came out as 0.5s. The shortfall is measured against the
// recording's own length and added to the last frame's delay with gifsicle (as encodeGif's lossy
// pass, fetched with npx). If gifsicle isn't available the GIF is left as encoded.
function holdLastFrameToEnd(gifPath: string, recordedSeconds: number): void {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pts_time,duration_time', '-of', 'csv=p=0', gifPath], { encoding: 'utf8' })
  const frames = (probe.stdout ?? '').trim().split('\n').map(l => l.split(',').map(Number)).filter(f => f.length === 2 && f.every(Number.isFinite))
  if (probe.status !== 0 || frames.length === 0) return
  const [lastPts, lastDur] = frames[frames.length - 1]
  const shortfall = recordedSeconds - (lastPts + lastDur)
  if (shortfall < 0.2) return
  const centis = Math.min(65535, Math.round((lastDur + shortfall) * 100))
  const fixed = gifPath + '.held.gif'
  // Options apply to the frames named after them, and naming frames also picks what's written, so
  // every earlier frame is named first, unchanged.
  const n = frames.length
  const keep = n > 1 ? [`#0-${n - 2}`] : []
  const r = spawnSync('npx', ['--yes', 'gifsicle@7', gifPath, ...keep, '--delay', String(centis), `#${n - 1}`, '-o', fixed],
    { stdio: 'ignore', shell: process.platform === 'win32' })
  if (r.status === 0 && fs.existsSync(fixed)) {
    fs.renameSync(fixed, gifPath)
    log(`Held the last frame for ${(centis / 100).toFixed(1)}s, to the end of the recording.`)
  }
}

// Uploads under a content-hashed name and returns its public URL. The bucket denies any write
// without If-None-Match: *, so an existing key is never replaced; S3 answers 412 when this exact
// content is already there, which just means it was published before.
function upload(file: string, bucket: string, baseUrl: string): string {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12)
  const key = `demo.${hash}.gif`
  log(`Uploading to s3://${bucket}/${key}…`)
  const put = spawnSync('aws', [
    's3api', 'put-object',
    '--bucket', bucket, '--key', key, '--body', file,
    '--content-type', 'image/gif',
    '--cache-control', 'public, max-age=31536000, immutable',
    '--if-none-match', '*',
  ], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] })
  if (put.status !== 0) {
    if (!put.stderr.includes('PreconditionFailed')) throw new Error(`aws s3api put-object failed:\n${put.stderr}`)
    log(`${key} is already published with identical content.`)
  }
  return `${baseUrl}/${key}`
}

function pointReadmeAt(url: string): void {
  const readme = fs.readFileSync(README, 'utf8')
  if (!README_GIF_URL.test(readme)) {
    err(`README.md has no static.traceroost.com demo GIF link to update; add ${url} by hand.`)
    return
  }
  fs.writeFileSync(README, readme.replace(README_GIF_URL, url))
  log(`Pointed README.md at ${url}. Commit it to publish the new GIF.`)
}

// The org profile lives in its own repo, so it's updated through the GitHub API (as whoever `gh` is
// logged in as) and goes live at once, unlike README.md, which waits for its commit. Its failure
// doesn't fail the run: the GIF is already published, and the message says what to do by hand.
function pointOrgProfileAt(url: string): boolean {
  const manual = `update ${ORG_PROFILE_REPO}/${ORG_PROFILE_PATH}'s demo GIF link to ${url} by hand`
  const get = spawnSync('gh', ['api', `repos/${ORG_PROFILE_REPO}/contents/${ORG_PROFILE_PATH}`], { encoding: 'utf8' })
  if (get.status !== 0) {
    err(`could not read the org profile (${get.stderr.trim()}); ${manual}.`)
    return false
  }
  const file = JSON.parse(get.stdout) as { sha: string; content: string }
  const text = Buffer.from(file.content, 'base64').toString('utf8')
  if (!README_GIF_URL.test(text)) {
    err(`the org profile has no static.traceroost.com demo GIF link; ${manual}.`)
    return false
  }
  const updated = text.replace(README_GIF_URL, url)
  if (updated === text) {
    log(`The org profile already points at ${url}.`)
    return true
  }
  const put = spawnSync('gh', ['api', '-X', 'PUT', `repos/${ORG_PROFILE_REPO}/contents/${ORG_PROFILE_PATH}`, '--input', '-'], {
    encoding: 'utf8',
    input: JSON.stringify({ message: 'Profile: point at the re-recorded demo GIF', content: Buffer.from(updated).toString('base64'), sha: file.sha }),
  })
  if (put.status !== 0) {
    err(`could not update the org profile (${put.stderr.trim()}); ${manual}.`)
    return false
  }
  log(`Pointed the org profile (github.com/traceroost) at ${url}; that commit is live now.`)
  return true
}

// ── Browser setup ────────────────────────────────────────────────────────────

// The dashboard's font stack is -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui: on
// Linux the first three don't exist and system-ui falls back to DejaVu Sans, which sets every
// number wider and every label heavier than the macOS recording. Where Inter is installed, a
// scratch fontconfig file makes it the sans-serif and system-ui face for this browser only.
function browserEnv(scratchRoot: string): NodeJS.ProcessEnv {
  const env = { ...process.env }
  if (os.platform() !== 'linux') return env
  const fc = spawnSync('fc-list', [':family=Inter', 'family'], { encoding: 'utf8' })
  if (fc.status !== 0 || !fc.stdout.trim()) {
    log('Inter is not installed; the dashboard will render in the system sans-serif (DejaVu), not as on macOS.')
    return env
  }
  const conf = path.join(scratchRoot, 'fonts.conf')
  fs.writeFileSync(conf, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <alias binding="strong"><family>system-ui</family><prefer><family>Inter</family></prefer></alias>
  <alias binding="strong"><family>sans-serif</family><prefer><family>Inter</family></prefer></alias>
</fontconfig>
`)
  env.FONTCONFIG_FILE = conf
  return env
}

// Holds one --still in the recording: the picture centred on the dashboard's background, under a
// small label, with its caption in the same bar the tour uses. The page is replaced, so this only
// runs after the tour; the overlay's init script draws the bar on the new page too.
async function showStill(page: import('playwright').Page, still: Still): Promise<void> {
  const dark = THEME === 'dark'
  const src = `data:image/png;base64,${fs.readFileSync(still.file).toString('base64')}`
  const bg = dark ? '#1e1e1e' : '#ffffff'
  const fg = dark ? '#e6e6e6' : '#1f2328'
  const label = STILL_LABEL
    ? `<div class="label"><span class="mark">trace<b>roost</b></span><span class="pill">${escapeHtml(STILL_LABEL)}</span></div>`
    : ''
  await page.setContent(`<!doctype html><html><head><style>
    html, body { margin: 0; height: 100%; background: ${bg}; color: ${fg}; font-family: Inter, -apple-system, system-ui, sans-serif; overflow: hidden; }
    #sa-wrap { height: 100vh; display: flex; flex-direction: column; box-sizing: border-box; padding: 14px 24px 18px; }
    .label { display: flex; align-items: center; gap: 10px; height: 30px; flex: 0 0 auto; }
    .mark { font-size: 19px; font-weight: 600; letter-spacing: -0.01em; }
    .mark b { color: #14b8a6; font-weight: 600; }
    .pill { font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; border: 1px solid ${dark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.2)'}; }
    .shot { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; }
    .shot img { max-width: 100%; max-height: 100%; border-radius: 8px; border: 1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.14)'}; }
  </style></head><body><div id="sa-wrap">${label}<div class="shot"><img alt="" src="${src}"></div></div></body></html>`)
  await page.locator('.shot img').evaluate((img: HTMLImageElement) => img.decode().catch(() => {}))
  await ensureOverlay(page, THEME)
  await recordedStage(page, SPEED).caption(still.caption)
  log(`  → still: ${path.basename(still.file)} (${still.ms / 1000}s)`)
  await page.waitForTimeout(still.ms / SPEED)
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (!DRY_RUN && fs.existsSync(OUT) && !FORCE) {
    err(`${OUT} already exists.`)
    err('Pass --force to overwrite it, or --out <path> to write somewhere else for review first.')
    process.exit(1)
  }

  if (!DRY_RUN && !haveFfmpeg()) {
    err('ffmpeg is not on PATH. It is required to convert the recorded video to a GIF.')
    err('  macOS:   brew install ffmpeg')
    err('  Debian/Ubuntu: sudo apt install ffmpeg')
    err('Or pass --dry-run to run the tour without recording (for tuning pause lengths).')
    process.exit(1)
  }

  // Resolved before recording so a missing stack or credential fails in seconds, not after
  // a full tour.
  let bucket = ''
  let baseUrl = ''
  if (UPLOAD) {
    for (const cmd of ['aws', 'pulumi']) {
      if (!haveCommand(cmd)) {
        err(`${cmd} is not on PATH. It is required to upload the GIF. Pass --no-upload to only write it locally.`)
        process.exit(1)
      }
    }
    if (ORG_PROFILE && spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status !== 0) {
      err('gh is not on PATH or not logged in. It is required to update the org profile. Run `gh auth login`, or pass --no-org-profile.')
      process.exit(1)
    }
    try {
      bucket = staticStackOutput('bucketName')
      baseUrl = staticStackOutput('url')
    } catch (e) {
      err(String(e instanceof Error ? e.message : e))
      process.exit(1)
    }
  }

  let chromium: import('playwright').BrowserType
  try {
    const pw = await import('playwright')
    chromium = pw.chromium
  } catch {
    err('playwright is not installed. Run:')
    err('  pnpm add -D playwright')
    err('  npx playwright install chromium')
    process.exit(1)
  }

  // ── Scratch environment ─────────────────────────────────────────────────────
  // The isolation rules (scratch HOME, TRACEROOST_NO_AUTOCONFIG=1) live in scratch-instance.ts,
  // shared with demo/capture-stills.ts.
  let inst: ScratchInstance
  try {
    inst = await startScratchInstance({ edition: EDITION, uiPort: UI_PORT, otlpPort: OTLP_PORT, prefix: 'traceroost-democapture-', log })
  } catch (e) {
    err(String(e instanceof Error ? e.message : e))
    process.exit(1)
  }
  const scratchRoot = inst.root
  const scratchFrames = path.join(scratchRoot, 'frames')
  const token = inst.token
  let exitCode = 0

  try {
    const browser = await chromium.launch({
      headless: !HEADED,
      executablePath: process.env.TRACEROOST_CHROMIUM || undefined,
      env: browserEnv(scratchRoot),
    })
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: FRAME_HEIGHT },
      deviceScaleFactor: SCALE,
      colorScheme: THEME,
      // Reduced motion, for the encoder's sake rather than the viewer's: the tour walks the
      // Analytics and Advisor view menus, and a smooth scroll is a second of frames no two of
      // which are alike, so mpdecimate can drop none of them. Twelve of those put the first
      // recording of this tour at 7.09 MB even on the most aggressive rung, against a 4.9 MB
      // budget. media/src/a11y.ts's scrollBehavior() honours this and jumps instead, which also
      // reads better at 10 fps than a scroll sampled every 100ms. demo/browser.ts does NOT set
      // it — there the scrolling is the point.
      reducedMotion: 'reduce',
    })
    // Matches media/src/state.ts's THEME_STORAGE_KEY — set before the app's own anti-flash
    // script runs (standalone/server.ts) so it picks up the explicit choice on first paint
    // instead of the scratch profile's default ("system").
    await context.addInitScript(theme => {
      try { localStorage.setItem('traceroost-theme', theme) } catch { /* ignore */ }
    }, THEME)
    await installOverlay(context, THEME)
    const page = await context.newPage()
    const stage = recordedStage(page, SPEED)
    await page.goto(`http://localhost:${UI_PORT}/?token=${token}`)
    await page.waitForLoadState('domcontentloaded')
    log('Browser open. Starting replay…')

    const { done: replayDone } = startReplay(inst, {
      // The home cut waits for the whole story before recording, so there's no race to win. The
      // install cut wants sessions arriving at a pace you can see: about one chapter every 3s.
      speed: HOME ? 8 : INSTALL ? SPEED * 2 : SPEED * REPLAY_SPEED_MULT,
      scenario: SCENARIO,
      agents: AGENTS || undefined,
      // Under petstore/ so the Repo column and Advisor read "petstore/pethaven", not the scratch
      // directory's random name (demo/capture-stills.ts seeds it the same way).
      demoRepo: OUTCOMES ? path.join(scratchRoot, 'petstore', 'pethaven') : undefined,
      // Only a recording wants the chapters spread: `demo:show` leaves this off so sessions still
      // arrive live while you watch.
      spreadDays: SPREAD_DAYS,
    }, log)

    // Recording starts once there's something worth a first frame. The first frame is also what a
    // README shows while the GIF loads, and what a still preview of it shows. The home cut waits for
    // the whole story plus the outcome grace window; the README cut waits only for the trace it
    // opens (the story's third chapter), so later chapters still arrive while it records.
    if (HOME) {
      await replayDone
      log('Replay done; letting outcomes resolve before recording…')
      await page.reload()
      await page.locator('#sessions-content table tbody tr').first().waitFor({ state: 'visible', timeout: 20_000 })
      await page.waitForTimeout(4000)
    } else if (INSTALL) {
      // Two chapters (six sessions) in, so the first frame isn't an empty table and there are
      // still rows of the table left for the next chapters to arrive into.
      await page.locator('#sessions-content table tbody tr').nth(5).waitFor({ state: 'attached', timeout: 45_000 })
        .catch(() => log('  ! fewer than six sessions landed; recording anyway'))
      await page.waitForTimeout(600)
    } else if (!(await waitForDemoTrace(page, 45_000))) {
      log('  ! the demo trace never landed; recording anyway')
    }

    const recorder = DRY_RUN ? undefined : new ScreencastRecorder(page, scratchFrames)
    await recorder?.start(Math.round(WIDTH * SCALE), Math.round(FRAME_HEIGHT * SCALE))

    if (HOME) {
      await runHomeTour(page, { speed: SPEED, log, stage })
      for (const still of STILLS) await showStill(page, still)
    } else if (INSTALL) {
      await runInstallTour(page, { speed: SPEED, log, stage })
    } else {
      await runTour(page, { speed: SPEED, log, stage, initialWaitMs: 1500, demoTrace: true })
    }

    // Stop recording the moment the tour ends, *before* waiting for the replay. The replay
    // outlives the tour by several seconds (it still has scenarios to send), and every one of
    // those seconds used to be recorded: a motionless Traces table with its row count ticking up.
    // That tail was ~15% of the finished GIF, and since the encoder has a hard size budget, it
    // paid for that dead air by dropping frames from the tour itself.
    const recording = await recorder?.stop()
    await context.close()
    await browser.close()
    await replayDone

    if (DRY_RUN || !recording) {
      log('Dry run complete: no video recorded, no GIF written.')
      return
    }
    log(`Recorded ${recording.frames} frames over ${recording.seconds.toFixed(1)}s.`)

    let scratchGif: string | undefined
    for (const [i, decimate] of DECIMATE_LADDER.entries()) {
      log(`Encoding the GIF (${decimate})…`)
      const gif = encodeGif(recording.listPath, recording.lastHold, scratchRoot, decimate)
      const mb = (fs.statSync(gif).size / 1024 / 1024).toFixed(2)
      if (fs.statSync(gif).size <= MAX_BYTES) { scratchGif = gif; break }
      log(`${mb} MB is over the ${MAX_BYTES / 1024 / 1024} MB budget${i < DECIMATE_LADDER.length - 1 ? '; dropping more near-duplicate frames' : ''}.`)
    }
    if (!scratchGif) {
      throw new Error(`could not get the GIF under ${MAX_BYTES / 1024 / 1024} MB; try a higher --speed, a lower --fps, or a larger --max-mb`)
    }

    holdLastFrameToEnd(scratchGif, recording.seconds)
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.copyFileSync(scratchGif, OUT)
    const sizeKb = (fs.statSync(OUT).size / 1024).toFixed(0)
    log(`Wrote ${OUT} (${sizeKb} KB).`)

    if (UPLOAD) {
      const url = upload(OUT, bucket, baseUrl)
      log(`Published ${url}`)
      pointReadmeAt(url)
      if (ORG_PROFILE) pointOrgProfileAt(url)
    }
  } catch (e) {
    exitCode = 1
    err(String(e instanceof Error ? e.message : e))
  } finally {
    await inst.stop()
  }

  process.exit(exitCode)
}

main().catch(e => {
  err(String(e))
  process.exit(1)
})
