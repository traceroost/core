/**
 * Spend cap for Claude Code sessions: a PreToolUse hook that warns once a session's estimated cost
 * passes one amount and refuses further tool calls once it passes another.
 *
 * The Budget Overrun signal only tells you after the fact; this stops the session while it runs.
 * Claude Code runs the hook before every tool call and passes the session's transcript path on
 * stdin. The hook prices that transcript (and its subagents' transcripts) with the same rates and
 * de-duplication as the dashboard, so the figure matches the trace's cost there, and answers:
 *
 *  - under the warning amount: nothing, exit 0, the call goes ahead;
 *  - past the warning amount: a one-time notice to you (a `systemMessage`), and the call goes ahead;
 *  - past the stop amount: exit 2 with a reason on stderr, which Claude Code shows the model as the
 *    reason the tool call was refused, so the agent stops working and tells you.
 *
 * Everything is local: no server, no network. It is opt-in (`traceroost guard install`) and is
 * removed with `traceroost guard uninstall`; TraceRoost's other setup never adds it.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { claudeUsageRows, claudeMainThreadUsage, claudeBilledModel, claudeAdvisorCalls } from './claudeUsageLines'
import { claudeOneHourCacheWrites } from './claudeCacheTtl'
import { calcEntryCostUsd } from './pricing'
import { readIfExists, writeConfigFile } from './autoConfigNode'

export interface GuardLimits {
  /** Refuse tool calls once the session's estimated cost reaches this, in USD. */
  stopAtUsd: number
  /** Tell you once when the cost reaches this, in USD. Omitted: no warning. */
  warnAtUsd?: number
}

export type GuardDecision =
  | { action: 'allow' }
  | { action: 'warn'; message: string }
  | { action: 'block'; message: string }

/** The marker that identifies TraceRoost's hook among a user's own. */
export const GUARD_HOOK_MARKER = ' guard check '

/** Estimated USD cost of one Claude Code transcript's lines: each model call once (the last,
 *  fullest usage snapshot of a streamed reply), at its own model's rate (its fast rate in fast
 *  mode), one-hour cache writes at their own rate, and any advisor it consulted at the advisor's. */
export function transcriptCostUsd(lines: string[]): number {
  const rows = lines.map(line => { try { return JSON.parse(line) as unknown } catch { return undefined } })
  let total = 0
  for (const i of claudeUsageRows(rows, claudeMainThreadUsage(rows))) {
    const row = rows[i] as Record<string, unknown>
    const msg = row.message as Record<string, unknown>
    const u = msg.usage as Record<string, unknown>
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const input = num(u.input_tokens)
    const cacheRead = num(u.cache_read_input_tokens)
    const cacheCreate = num(u.cache_creation_input_tokens)
    const model = typeof msg.model === 'string' ? claudeBilledModel(msg.model, u) : undefined
    total += calcEntryCostUsd({
      type: 'llm',
      model,
      // calcEntryCostUsd takes the prompt size inclusive of cache reads and writes.
      inputTokens: input + cacheRead + cacheCreate,
      cacheReadTokens: cacheRead,
      cacheCreateTokens: cacheCreate,
      cacheCreate1hTokens: claudeOneHourCacheWrites(u, cacheCreate),
      outputTokens: num(u.output_tokens),
    }, '')
    for (const adv of claudeAdvisorCalls(u)) {
      total += calcEntryCostUsd({
        type: 'llm',
        model: adv.model,
        inputTokens: adv.input + adv.cacheRead + adv.cacheCreate,
        cacheReadTokens: adv.cacheRead,
        cacheCreateTokens: adv.cacheCreate,
        cacheCreate1hTokens: adv.cacheCreate1h,
        outputTokens: adv.output,
      }, '')
    }
  }
  return total
}

/** The transcript and its subagents' transcripts (`<session>/subagents/*.jsonl`), which Claude Code
 *  writes beside it and which bill to the same session. */
export function sessionTranscriptFiles(transcriptPath: string): string[] {
  const files = [transcriptPath]
  const subDir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents')
  try {
    for (const f of fs.readdirSync(subDir)) {
      if (f.endsWith('.jsonl')) files.push(path.join(subDir, f))
    }
  } catch { /* no subagents */ }
  return files
}

export function sessionCostUsd(transcriptPath: string): number {
  let total = 0
  for (const f of sessionTranscriptFiles(transcriptPath)) {
    try { total += transcriptCostUsd(fs.readFileSync(f, 'utf-8').split('\n').filter(l => l.trim() !== '')) } catch { /* unreadable: skip */ }
  }
  return total
}

export function decide(costUsd: number, limits: GuardLimits, alreadyWarned: boolean): GuardDecision {
  const cost = `$${costUsd.toFixed(2)}`
  if (costUsd >= limits.stopAtUsd) {
    return {
      action: 'block',
      message: `TraceRoost spend cap: this session has cost about ${cost}, past the $${limits.stopAtUsd.toFixed(2)} cap. `
        + 'Stop here: do not call more tools. Tell the user what you finished, what is left, and that the spend cap stopped you; '
        + 'they can raise it with `traceroost guard install --stop-at <dollars>` or remove it with `traceroost guard uninstall`.',
    }
  }
  if (limits.warnAtUsd !== undefined && costUsd >= limits.warnAtUsd && !alreadyWarned) {
    return {
      action: 'warn',
      message: `TraceRoost: this session has cost about ${cost}, past your $${limits.warnAtUsd.toFixed(2)} warning. It will be stopped at $${limits.stopAtUsd.toFixed(2)}.`,
    }
  }
  return { action: 'allow' }
}

/** Where a session's one-time warning is remembered, so you are told once, not on every call. */
function warnedMarker(sessionId: string, dataDir: string): string {
  return path.join(dataDir, 'guard', `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.warned`)
}

/** Where Claude Code writes transcripts (the same places the log reader looks: CLAUDE_CONFIG_DIR,
 *  ~/.claude/projects, %APPDATA%\\Claude\\projects, $XDG_CONFIG_HOME/claude/projects). Kept here
 *  rather than imported from logReader.ts so the hook, which runs before every tool call, starts fast. */
export function claudeTranscriptRoots(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const configured = env['CLAUDE_CONFIG_DIR']
  if (configured) {
    return configured.split(',').map(p => p.trim()).filter(Boolean).map(p => (p.endsWith('projects') ? p : path.join(p, 'projects')))
  }
  const roots = [path.join(home, '.claude', 'projects')]
  if (env['APPDATA']) roots.push(path.join(env['APPDATA'], 'Claude', 'projects'))
  if (env['XDG_CONFIG_HOME']) roots.push(path.join(env['XDG_CONFIG_HOME'], 'claude', 'projects'))
  return roots
}

export function isUnderRoots(file: string, roots: string[]): boolean {
  const resolved = path.resolve(file)
  return resolved.endsWith('.jsonl') && roots.some(root => {
    const rel = path.relative(path.resolve(root), resolved)
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  })
}

export interface HookInput { session_id?: unknown; transcript_path?: unknown }

/** Runs one hook call. `isAllowedTranscript` keeps the hook to Claude Code's own transcripts, so a
 *  crafted path can't make it read another file. Fails open: anything it can't read lets the call
 *  through, since a broken guard must never stop someone's work. */
export function runGuardCheck(
  input: HookInput,
  limits: GuardLimits,
  opts: { dataDir: string; isAllowedTranscript: (p: string) => boolean },
): { exitCode: number; stdout?: string; stderr?: string } {
  const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : ''
  const sessionId = typeof input.session_id === 'string' && input.session_id ? input.session_id : path.basename(transcript, '.jsonl')
  if (!transcript || !opts.isAllowedTranscript(transcript) || !fs.existsSync(transcript)) return { exitCode: 0 }
  const marker = warnedMarker(sessionId, opts.dataDir)
  const decision = decide(sessionCostUsd(transcript), limits, fs.existsSync(marker))
  if (decision.action === 'block') return { exitCode: 2, stderr: decision.message }
  if (decision.action === 'warn') {
    try { fs.mkdirSync(path.dirname(marker), { recursive: true }); fs.writeFileSync(marker, '') } catch { /* warn again next time */ }
    return { exitCode: 0, stdout: JSON.stringify({ systemMessage: decision.message }) }
  }
  return { exitCode: 0 }
}

// ── Installing the hook ─────────────────────────────────────────────────────

export function claudeSettingsPath(): string {
  return path.join(os.homedir(), '.claude', 'settings.json')
}

type HookEntry = { matcher?: string; hooks?: Array<{ type?: string; command?: string }> }

/** Settings with TraceRoost's guard hook taken out and every other hook kept. */
function withoutGuard(settings: Record<string, unknown>): { settings: Record<string, unknown>; removed: boolean } {
  const hooks = settings.hooks as Record<string, unknown> | undefined
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks) || !Array.isArray(hooks.PreToolUse)) return { settings, removed: false }
  let removed = false
  const kept: HookEntry[] = []
  for (const entry of hooks.PreToolUse as HookEntry[]) {
    const inner = Array.isArray(entry?.hooks) ? entry.hooks : []
    const rest = inner.filter(h => !(typeof h?.command === 'string' && h.command.includes(GUARD_HOOK_MARKER)))
    if (rest.length !== inner.length) removed = true
    if (rest.length > 0 || inner.length === 0) kept.push(rest.length === inner.length ? entry : { ...entry, hooks: rest })
  }
  const nextHooks: Record<string, unknown> = { ...hooks }
  if (kept.length > 0) nextHooks.PreToolUse = kept
  else delete nextHooks.PreToolUse
  const next = { ...settings }
  if (Object.keys(nextHooks).length > 0) next.hooks = nextHooks
  else delete next.hooks
  return { settings: next, removed }
}

function quote(arg: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, '\\$1')}"`
}

export function guardCommand(nodePath: string, cliPath: string, limits: GuardLimits): string {
  const parts = [quote(nodePath), quote(cliPath), 'guard', 'check', '--stop-at', String(limits.stopAtUsd)]
  if (limits.warnAtUsd !== undefined) parts.push('--warn-at', String(limits.warnAtUsd))
  // GUARD_HOOK_MARKER (" guard check ") must appear in the command so uninstall can find it.
  return parts.join(' ')
}

async function readSettings(file: string): Promise<{ raw: string | undefined; settings?: Record<string, unknown>; error?: string }> {
  const raw = await readIfExists(file)
  if (raw === undefined || raw.trim() === '') return { raw, settings: {} }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { raw, error: `${file} is not a JSON object and was left untouched` }
    return { raw, settings: parsed as Record<string, unknown> }
  } catch (e) {
    return { raw, error: `${file} is not valid JSON (${(e as Error).message}) and was left untouched` }
  }
}

/** Adds the guard hook to Claude Code's user settings, replacing an earlier one. */
export async function installGuardHook(command: string, file = claudeSettingsPath()): Promise<{ changed: boolean; error?: string }> {
  const { raw, settings, error } = await readSettings(file)
  if (error || !settings) return { changed: false, error }
  if (settings.hooks !== undefined && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    return { changed: false, error: `${file} has a non-object "hooks" and was left untouched` }
  }
  const { settings: base } = withoutGuard(settings)
  const hooks = { ...((base.hooks as Record<string, unknown>) ?? {}) }
  const pre = Array.isArray(hooks.PreToolUse) ? [...(hooks.PreToolUse as HookEntry[])] : []
  pre.push({ matcher: '*', hooks: [{ type: 'command', command }] })
  hooks.PreToolUse = pre
  const next = { ...base, hooks }
  if (raw !== undefined && JSON.stringify(next) === JSON.stringify(settings)) return { changed: false }
  await writeConfigFile(file, JSON.stringify(next, null, 2) + '\n', raw !== undefined)
  return { changed: true }
}

/** Takes the guard hook out of Claude Code's user settings, leaving every other hook. */
export async function uninstallGuardHook(file = claudeSettingsPath()): Promise<{ changed: boolean; error?: string }> {
  const { raw, settings, error } = await readSettings(file)
  if (error || !settings) return { changed: false, error }
  const { settings: next, removed } = withoutGuard(settings)
  if (!removed) return { changed: false }
  await writeConfigFile(file, JSON.stringify(next, null, 2) + '\n', raw !== undefined)
  return { changed: true }
}

/** The installed hook's limits, read back from its command, or undefined when none is installed. */
export async function installedGuardLimits(file = claudeSettingsPath()): Promise<GuardLimits | undefined> {
  const { settings } = await readSettings(file).catch(() => ({ settings: undefined }))
  const pre = (settings?.hooks as Record<string, unknown> | undefined)?.PreToolUse
  if (!Array.isArray(pre)) return undefined
  for (const entry of pre as HookEntry[]) {
    for (const h of entry?.hooks ?? []) {
      if (typeof h?.command !== 'string' || !h.command.includes(GUARD_HOOK_MARKER)) continue
      const stop = /--stop-at (\d+(?:\.\d+)?)/.exec(h.command)
      const warn = /--warn-at (\d+(?:\.\d+)?)/.exec(h.command)
      if (stop) return { stopAtUsd: Number(stop[1]), ...(warn ? { warnAtUsd: Number(warn[1]) } : {}) }
    }
  }
  return undefined
}
