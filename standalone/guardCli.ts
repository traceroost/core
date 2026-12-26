/**
 * `traceroost guard` — a spend cap for Claude Code sessions (src/spendGuard.ts).
 *
 *   traceroost guard install --stop-at <dollars> [--warn-at <dollars>]
 *   traceroost guard uninstall
 *   traceroost guard status
 *   traceroost guard check --stop-at <dollars> [--warn-at <dollars>]   (what the hook runs)
 */

import * as fs from 'fs'
import { defaultDataDir } from '../src/serviceConfig'
import {
  claudeSettingsPath, claudeTranscriptRoots, guardCommand, installGuardHook, installedGuardLimits,
  isUnderRoots, runGuardCheck, uninstallGuardHook, type GuardLimits,
} from '../src/spendGuard'

export const GUARD_USAGE = `traceroost guard install --stop-at <dollars> [--warn-at <dollars>]
traceroost guard uninstall
traceroost guard status`

export interface GuardIo {
  log: (line: string) => void
  error: (line: string) => void
  readStdin: () => string
  write: (text: string) => void
  writeErr: (text: string) => void
  nodePath: string
  cliPath: string
  settingsFile: string
  dataDir: string
  roots: string[]
}

function defaultIo(): GuardIo {
  return {
    log: (l) => console.log(l),
    error: (l) => console.error(l),
    readStdin: () => { try { return fs.readFileSync(0, 'utf-8') } catch { return '' } },
    write: (t) => process.stdout.write(t),
    writeErr: (t) => process.stderr.write(t),
    nodePath: process.execPath,
    cliPath: process.argv[1] ?? '',
    settingsFile: claudeSettingsPath(),
    dataDir: process.env['DATA_DIR'] || defaultDataDir(),
    roots: claudeTranscriptRoots(),
  }
}

/** Parses `--stop-at` / `--warn-at`. Returns an error message for anything else. */
export function parseLimits(args: string[]): GuardLimits | string {
  let stop: number | undefined
  let warn: number | undefined
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    const value = Number(args[i + 1])
    if (flag !== '--stop-at' && flag !== '--warn-at') return `Unknown option: ${flag}`
    if (!Number.isFinite(value) || value <= 0) return `${flag} needs a dollar amount above 0`
    if (flag === '--stop-at') stop = value
    else warn = value
    i++
  }
  if (stop === undefined) return '--stop-at <dollars> is required'
  if (warn !== undefined && warn >= stop) return '--warn-at must be below --stop-at'
  return { stopAtUsd: stop, ...(warn !== undefined ? { warnAtUsd: warn } : {}) }
}

export async function runGuardCli(args: string[], io: GuardIo = defaultIo()): Promise<number> {
  const [sub, ...rest] = args
  if (sub === 'check') {
    const limits = parseLimits(rest)
    if (typeof limits === 'string') return 0 // a malformed hook never blocks work
    let input = {}
    try { input = JSON.parse(io.readStdin() || '{}') as object } catch { return 0 }
    const out = runGuardCheck(input, limits, { dataDir: io.dataDir, isAllowedTranscript: (p) => isUnderRoots(p, io.roots) })
    if (out.stdout) io.write(out.stdout + '\n')
    if (out.stderr) io.writeErr(out.stderr + '\n')
    return out.exitCode
  }
  if (sub === 'install') {
    const limits = parseLimits(rest)
    if (typeof limits === 'string') { io.error(`${limits}\n\n${GUARD_USAGE}`); return 1 }
    const command = guardCommand(io.nodePath, io.cliPath, limits)
    const res = await installGuardHook(command, io.settingsFile)
    if (res.error) { io.error(res.error); return 1 }
    io.log(`Spend cap ${res.changed ? 'set' : 'already set'} for Claude Code: tool calls stop once a session's estimated cost reaches $${limits.stopAtUsd.toFixed(2)}`
      + (limits.warnAtUsd !== undefined ? `, with a warning at $${limits.warnAtUsd.toFixed(2)}` : '') + '.')
    io.log(`Added to ${io.settingsFile}. It applies to Claude Code sessions started from now on.`)
    if (/[\\/]_npx[\\/]/.test(io.cliPath)) {
      io.log('Note: this ran from npx\'s cache, which npm can clear. Install TraceRoost globally or with Homebrew and run this again, so the hook keeps working.')
    }
    return 0
  }
  if (sub === 'uninstall') {
    const res = await uninstallGuardHook(io.settingsFile)
    if (res.error) { io.error(res.error); return 1 }
    io.log(res.changed ? `Spend cap removed from ${io.settingsFile}.` : 'No spend cap was set.')
    return 0
  }
  if (sub === 'status') {
    const limits = await installedGuardLimits(io.settingsFile)
    io.log(limits
      ? `Spend cap on: tool calls stop at $${limits.stopAtUsd.toFixed(2)} per Claude Code session${limits.warnAtUsd !== undefined ? `, warning at $${limits.warnAtUsd.toFixed(2)}` : ''}.`
      : 'No spend cap is set. Set one with: traceroost guard install --stop-at <dollars>')
    return 0
  }
  io.error(GUARD_USAGE)
  return 1
}
