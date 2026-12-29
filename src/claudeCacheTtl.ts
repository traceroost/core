/**
 * Claude cache writes come in two TTLs, billed differently: a 5-minute write at 1.25x input, a
 * 1-hour write at 2x (pricing.ts oneHourCacheWriteRate). Claude Code's transcripts record the split
 * on every response (`usage.cache_creation.ephemeral_{5m,1h}_input_tokens`); its OTEL
 * `claude_code.llm_request` span carries only the flat `cache_creation_tokens`. Main-thread calls
 * write almost all of their cache with the 1-hour TTL and subagent calls the 5-minute one, so
 * pricing OTEL writes as 5-minute understated a typical Claude trace.
 *
 * The span does carry the API `request_id`, which the transcript records as `requestId`, so a call's
 * split is looked up exactly; nothing is inferred. A call whose transcript record isn't on disk yet
 * keeps every write at the 5-minute rate until a later summary finds it.
 */

import * as fs from 'fs'
import * as path from 'path'
import type { SessionSummaryCard } from './summarizers/summarizerTypes'

/** A Claude response's 1-hour cache writes: `usage.cache_creation.ephemeral_1h_input_tokens`, the
 *  TTL breakdown of the flat `cache_creation_input_tokens` (`ephemeral_5m_input_tokens` is the
 *  rest). The flat counter stays authoritative, so the subset is clamped to it; an absent or
 *  malformed breakdown reads as 0, every write at the 5-minute rate. */
export function claudeOneHourCacheWrites(usage: Record<string, unknown> | undefined, cacheCreate: number): number {
  const fromIterations = messageIterationsOneHour(usage)
  const v = fromIterations ?? oneHourOf(usage?.['cache_creation'])
  return v > 0 ? Math.min(v, Math.max(0, cacheCreate)) : 0
}

function oneHourOf(breakdown: unknown): number {
  if (!breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) return 0
  const v = (breakdown as Record<string, unknown>)['ephemeral_1h_input_tokens']
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** A response with an advisor call lists its own model calls as `message` entries of
 *  `usage.iterations`, and then the top-level `cache_creation` breakdown covers only the first of
 *  them while `cache_creation_input_tokens` covers them all. The 1-hour writes are then the sum of
 *  the `message` entries' own breakdowns, when every one of them has one; otherwise undefined (use
 *  the top-level breakdown). */
function messageIterationsOneHour(usage: Record<string, unknown> | undefined): number | undefined {
  const iterations = usage?.['iterations']
  if (!Array.isArray(iterations)) return undefined
  const messages = iterations.filter(it => it && typeof it === 'object' && (it as Record<string, unknown>)['type'] === 'message') as Record<string, unknown>[]
  if (messages.length < 2) return undefined
  let sum = 0
  for (const m of messages) {
    const b = m['cache_creation']
    if (!b || typeof b !== 'object' || Array.isArray(b)) return undefined
    sum += oneHourOf(b)
  }
  return sum
}

interface FileTtl { mtimeMs: number; size: number; byRequest: Map<string, number> }

const MAX_FILES = 256
const cache = new Map<string, FileTtl>()
/** Every request id found so far → its 1-hour writes (0 when it wrote none). A response's cache
 *  writes are fixed once it is on disk, so a found id is never looked up again. */
const MAX_RESOLVED = 50_000
const resolved = new Map<string, number>()
/** A session's transcripts are listed (a directory scan per Claude projects root) at most this
 *  often while some of its calls are still missing from them. */
export const TTL_RESCAN_MS = 5_000
const lastScan = new Map<string, number>()
/** A call still missing from its session's transcripts this long after it was made never will be
 *  found (Claude Code writes a response as it streams; the transcript may have been deleted, or the
 *  call is one it never logs). After a scan it is recorded as found with no 1-hour writes, the rate
 *  it already had, so a summary pass stops listing the transcripts for it every TTL_RESCAN_MS. */
export const TTL_GIVE_UP_MS = 10 * 60_000
/** ...and only after this many scans missed it, so one scan that ran before the transcript was
 *  reachable (a projects root not mounted yet) doesn't settle it. */
export const TTL_GIVE_UP_SCANS = 3
const misses = new Map<string, number>()

/** Reads the 1-hour writes of every response in `filePath`, keyed by requestId. Transcripts only
 *  grow, so a file that grew is read from where the last read stopped; one that shrank (or was
 *  replaced) is read again in full. */
function fileTtl(filePath: string): Map<string, number> {
  let stat: fs.Stats
  try { stat = fs.statSync(filePath) } catch { cache.delete(filePath); return new Map() }
  const prev = cache.get(filePath)
  if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) return prev.byRequest
  const grew = prev !== undefined && stat.size > prev.size
  const byRequest = grew ? prev.byRequest : new Map<string, number>()
  const start = grew ? prev.size : 0
  let text = ''
  try {
    const fd = fs.openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(stat.size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      text = buf.toString('utf8')
    } finally { fs.closeSync(fd) }
  } catch { return byRequest }
  // A read can end mid-line while the file is being written; only whole lines count, and the next
  // read starts at the partial line again.
  const lastNewline = text.lastIndexOf('\n')
  const whole = lastNewline >= 0 ? text.slice(0, lastNewline) : ''
  for (const line of whole.split('\n')) {
    // Every response with a request id is recorded (0 without a 1-hour breakdown), so a call is
    // found once and never looked up again.
    if (!line.includes('"requestId"') || !line.includes('"usage"')) continue
    let row: Record<string, unknown>
    try { row = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (row['type'] !== 'assistant' || typeof row['requestId'] !== 'string' || !row['requestId']) continue
    const usage = (row['message'] as Record<string, unknown> | undefined)?.['usage'] as Record<string, unknown> | undefined
    const cacheCreate = typeof usage?.['cache_creation_input_tokens'] === 'number' ? usage['cache_creation_input_tokens'] : 0
    const oneHour = claudeOneHourCacheWrites(usage, cacheCreate)
    // Streaming snapshots of one response repeat its usage; the largest is the final one.
    if (oneHour >= (byRequest.get(row['requestId']) ?? 0)) byRequest.set(row['requestId'], oneHour)
  }
  const readTo = start + Buffer.byteLength(lastNewline >= 0 ? text.slice(0, lastNewline + 1) : '', 'utf8')
  cache.delete(filePath)
  cache.set(filePath, { mtimeMs: readTo === stat.size ? stat.mtimeMs : -1, size: readTo, byRequest })
  while (cache.size > MAX_FILES) cache.delete(cache.keys().next().value as string)
  return byRequest
}

/** A main transcript's subagent transcripts: `<project>/<session>/subagents/**\/agent-*.jsonl`
 *  (workflow subagents sit one level deeper). */
function subagentFiles(mainTranscript: string): string[] {
  const root = path.join(path.dirname(mainTranscript), path.basename(mainTranscript, '.jsonl'), 'subagents')
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let names: fs.Dirent[]
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const d of names) {
      const p = path.join(dir, d.name)
      if (d.isDirectory() && depth < 3) walk(p, depth + 1)
      else if (d.isFile() && d.name.endsWith('.jsonl')) out.push(p)
    }
  }
  walk(root, 0)
  return out
}

function remember(requestId: string, oneHour: number): void {
  resolved.delete(requestId)
  resolved.set(requestId, oneHour)
  while (resolved.size > MAX_RESOLVED) resolved.delete(resolved.keys().next().value as string)
}

/**
 * Gives a Claude OTEL card's calls their 1-hour cache writes, from the transcripts of its session
 * (`findTranscripts(claudeSessionId)`, as findClaudeTranscripts returns them, and their subagent
 * files). Only calls that carry a `requestId` and cache writes are looked up; the card's own total
 * is the sum. Runs on every summary pass, so the filesystem is touched only for calls not found
 * yet, and at most once per TTL_RESCAN_MS per session.
 */
export function applyClaudeCacheTtl(
  card: SessionSummaryCard,
  claudeSessionId: string,
  findTranscripts: (claudeSessionId: string) => string[],
  nowMs = Date.now(),
): void {
  const calls = card.timeline.filter(e => e.requestId && (e.cacheCreateTokens ?? 0) > 0)
  if (calls.length === 0) return
  const missing = calls.filter(e => !resolved.has(e.requestId as string))
  if (missing.length > 0 && nowMs - (lastScan.get(claudeSessionId) ?? -Infinity) >= TTL_RESCAN_MS) {
    lastScan.delete(claudeSessionId)
    lastScan.set(claudeSessionId, nowMs)
    while (lastScan.size > MAX_FILES) lastScan.delete(lastScan.keys().next().value as string)
    const files = findTranscripts(claudeSessionId).flatMap(f => [f, ...subagentFiles(f)])
    const maps = files.map(fileTtl)
    for (const e of missing) {
      const id = e.requestId as string
      const found = maps.find(m => m.has(id))
      if (found) { remember(id, found.get(id) as number); misses.delete(id); continue }
      const n = (misses.get(id) ?? 0) + 1
      if (n >= TTL_GIVE_UP_SCANS && nowMs - (Date.parse(e.timestamp) || nowMs) > TTL_GIVE_UP_MS) {
        remember(id, 0)
        misses.delete(id)
      } else {
        misses.delete(id)
        misses.set(id, n)
        while (misses.size > MAX_RESOLVED) misses.delete(misses.keys().next().value as string)
      }
    }
  }
  for (const e of calls) {
    const oneHour = Math.min(resolved.get(e.requestId as string) ?? 0, e.cacheCreateTokens ?? 0)
    if (oneHour > 0) e.cacheCreate1hTokens = oneHour
    else delete e.cacheCreate1hTokens
  }
  const total = card.timeline.reduce((sum, e) => sum + (e.cacheCreate1hTokens ?? 0), 0)
  if (total > 0) card.cacheCreate1hTokens = Math.min(total, card.cacheCreateTokens)
  else delete card.cacheCreate1hTokens
}

/** For tests: forget every file read. */
export function clearClaudeCacheTtl(): void { cache.clear(); resolved.clear(); lastScan.clear(); misses.clear() }
