/**
 * A fully isolated standalone instance for the scripts that capture the product
 * (demo/capture-gif.ts, demo/capture-stills.ts): a fresh production build, a server started with
 * a scratch HOME and DATA_DIR and TRACEROOST_NO_AUTOCONFIG=1, and the synthetic replay sent to it.
 *
 * Both layers of isolation live here, once, so the two capture scripts can't drift apart on them:
 * TRACEROOST_NO_AUTOCONFIG=1 is the real off-switch, and the scratch HOME is a second,
 * independent layer (if a future auto-config call site forgets to check the env var, it still
 * can't reach the real ~/.claude, ~/.codex, or VS Code Copilot config, because "home" itself is
 * fake for the whole lifetime of the server).
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { waitForAuthToken } from './authToken'

type Logger = (msg: string) => void

const REPO_ROOT = path.join(__dirname, '..')

export interface ScratchInstance {
  /** Scratch directory holding home/, data/ and anything else the caller puts there. */
  root: string
  home: string
  uiPort: number
  otlpPort: number
  /** The UI auth token; every page load needs `?token=` (src/httpSecurity.ts). */
  token: string
  /** Kills the replay (if any) and the server, then deletes the scratch directory. */
  stop(): Promise<void>
  /** Registers a replay process so stop() kills it too (startReplay calls this). */
  trackReplay(p: ChildProcess): void
}

export interface ScratchOptions {
  edition: 'core' | 'full'
  uiPort: number
  otlpPort: number
  /** mkdtemp prefix, e.g. 'traceroost-democapture-'. */
  prefix: string
  log: Logger
}

function checkServer(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: '/', timeout: 2000 },
      () => resolve(true)
    )
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })
}

async function waitForServer(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await checkServer(port)) return true
    await new Promise(r => setTimeout(r, 300))
  }
  return false
}

// Waits (briefly) for the child to actually exit before returning, so the scratch directory
// isn't removed out from under a shutdown handler still trying to write to it (the standalone
// server saves its in-memory spans to DATA_DIR on SIGTERM): cosmetic (a removed scratch dir
// is harmless either way), but a clean exit beats a spurious ENOENT stack trace in the log.
export function killAndWait(child: ChildProcess | undefined, timeoutMs = 3000): Promise<void> {
  if (!child || child.exitCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(resolve, timeoutMs)
    child.once('exit', () => { clearTimeout(timer); resolve() })
    child.kill()
  })
}

/** Builds the standalone bundle and starts it on scratch HOME/DATA_DIR. On any failure the
 *  scratch directory is cleaned up before the error is rethrown. */
export async function startScratchInstance(opts: ScratchOptions): Promise<ScratchInstance> {
  const { edition, uiPort, otlpPort, log } = opts
  const root = fs.mkdtempSync(path.join(os.tmpdir(), opts.prefix))
  const home = path.join(root, 'home')
  const data = path.join(root, 'data')
  for (const d of [home, data]) fs.mkdirSync(d, { recursive: true })
  log(`Scratch environment: ${root}`)

  let server: ChildProcess | undefined
  let replay: ChildProcess | undefined
  const stop = async () => {
    await killAndWait(replay)
    await killAndWait(server)
    fs.rmSync(root, { recursive: true, force: true })
  }

  try {
    log(`Building the standalone bundle (node esbuild.js --production --edition=${edition})…`)
    const build = spawnSync(process.execPath, [path.join(REPO_ROOT, 'esbuild.js'), '--production', `--edition=${edition}`], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    })
    if (build.status !== 0) throw new Error('esbuild failed; see output above')

    log(`Starting standalone server on port ${uiPort} (OTLP ${otlpPort}): scratch HOME, auto-configure disabled…`)
    server = spawn(process.execPath, [path.join(REPO_ROOT, 'standalone', 'server.js')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home, // Windows equivalent of HOME, same belt-and-suspenders reasoning
        DATA_DIR: data,
        UI_PORT: String(uiPort),
        OTLP_PORT: String(otlpPort),
        TRACEROOST_NO_AUTOCONFIG: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout?.on('data', d => process.stdout.write(`  [server] ${d}`))
    server.stderr?.on('data', d => process.stderr.write(`  [server] ${d}`))

    if (!(await waitForServer(uiPort, 20_000))) throw new Error(`standalone server did not come up on port ${uiPort} within 20s`)
    log('Server is up.')

    // Every UI request is authenticated, unconditionally, even on loopback (src/httpSecurity.ts):
    // navigating without the token gets a 401 page with no tab bar at all, and a tour then
    // "succeeds" having silently clicked nothing.
    const token = await waitForAuthToken(home)
    if (!token) throw new Error(`could not read the auth token from ${home}/.traceroost/config.json`)

    return { root, home, uiPort, otlpPort, token, stop, trackReplay: p => { replay = p } }
  } catch (e) {
    await stop()
    throw e
  }
}

export interface ReplayOptions {
  speed: number
  scenario: string
  agents?: string
  /** Seed a scratch git repo here so sessions get real merged / committed / uncommitted outcomes. */
  demoRepo?: string
  /** --spread-days for the story scenario; 0 or undefined leaves every chapter in the last hour. */
  spreadDays?: number
}

/** Starts demo/replay.ts against the instance. `done` never rejects: a replay that fails is
 *  logged, since a capture can still use whatever landed. */
export function startReplay(inst: ScratchInstance, opts: ReplayOptions, log: Logger): { proc: ChildProcess; done: Promise<void> } {
  const replayArgs = [
    path.join(__dirname, 'replay.ts'),
    '--speed', String(opts.speed),
    '--port', String(inst.otlpPort),
    '--scenario', opts.scenario,
    ...(opts.agents ? ['--agents', opts.agents] : []),
    // Backdated past the dashboard's 2-minute active-session grace window so outcomes resolve
    // while a capture is still running.
    ...(opts.demoRepo ? ['--demo-repo', opts.demoRepo, '--backdate-min', '5'] : []),
    // Only the story has chapters to spread. See --spread-days in replay.ts: without it both
    // over-time charts draw a single bar.
    ...(opts.scenario === 'story' && opts.spreadDays && opts.spreadDays > 0 ? ['--spread-days', String(opts.spreadDays)] : []),
  ]
  const proc = spawn(process.execPath, [path.join(__dirname, 'run-ts.js'), ...replayArgs], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  inst.trackReplay(proc)
  proc.stdout?.on('data', d => process.stdout.write(`  [replay] ${d}`))
  proc.stderr?.on('data', d => process.stderr.write(`  [replay] ${d}`))
  // The catch is attached here, at creation, not where the caller awaits it: a replay that fails
  // while the caller is busy elsewhere would otherwise be an unhandled rejection, which takes the
  // whole process down mid-capture.
  const done = new Promise<void>((resolve, reject) => {
    proc.on('error', reject)
    proc.on('exit', code => (code === 0 || code === null) ? resolve() : reject(new Error(`replay exited with code ${code}`)))
  }).catch(e => log(`(replay reported: ${e.message}; continuing with whatever landed)`))
  return { proc, done }
}
