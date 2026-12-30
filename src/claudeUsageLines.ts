import { stripDateSuffix } from './pricing'
import { claudeOneHourCacheWrites } from './claudeCacheTtl'

type Row = Record<string, unknown>;

/** Select whole cumulative usage snapshots; never discard content blocks.
 * Claude output grows within a request. Prefer the greatest output snapshot,
 * and the later record on ties. Missing IDs stay independent. Conflicting
 * non-monotonic producer formats are outside this reconciliation contract.
 */
export function claudeUsageLines(lines: string[]): Set<number> {
  const rows = lines.map(line => {
    try { return JSON.parse(line) as unknown } catch { return undefined }
  })
  return claudeUsageRows(rows, claudeMainThreadUsage(rows))
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** What identifies one response's usage: its message id and its prompt counts. */
function usageSignature(msg: Row, usage: Row): string {
  return JSON.stringify([msg.id, num(usage.input_tokens), num(usage.cache_read_input_tokens), num(usage.cache_creation_input_tokens)])
}

/** The usage of every main-thread (not sidechain) response in a transcript, for claudeUsageRows to
 *  recognize a sidechain line that only replays one of them. Pass the whole file's rows: the
 *  replay can come in a later turn than the response it repeats. */
export function claudeMainThreadUsage(rows: unknown[]): Set<string> {
  const out = new Set<string>()
  for (const parsed of rows) {
    const row = parsed as Row | undefined
    if (!row || row.type !== 'assistant' || row.isSidechain === true) continue
    const msg = row.message as Row | undefined
    const usage = msg?.usage as Row | undefined
    if (usage && typeof msg?.id === 'string' && msg.id) out.add(usageSignature(msg, usage))
  }
  return out
}

/** claudeUsageLines() over lines the caller already parsed: `rows[i]` is line i's JSON.parse
 *  result, or undefined when it didn't parse.
 *
 *  `mainThread` (claudeMainThreadUsage over the whole file) drops a sidechain line that replays a
 *  main-thread response: Claude Code's /btw side question writes the parent response again on its
 *  sidechain with the same message id and the same prompt counts under a new request id, which is
 *  one charge, not two. A sidechain response of its own (a different message id, or the same id
 *  with different counts, as a gateway that reuses ids writes) is still counted. */
export function claudeUsageRows(rows: unknown[], mainThread?: ReadonlySet<string>): Set<number> {
  const selected = new Map<string, { index: number; output: number }>()
  const result = new Set<number>()
  rows.forEach((parsed, index) => {
    if (parsed === undefined) return
    const row = parsed as Row
    if (!row || row.type !== 'assistant') return
    const msg = row.message as Row | undefined
    const usage = msg?.usage as Row | undefined
    if (!usage) return
    const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
    if (typeof msg?.id !== 'string' || !msg.id) { result.add(index); return }
    if (row.isSidechain === true && mainThread?.has(usageSignature(msg, usage))) return
    const key = JSON.stringify([row.sessionId ?? row.session_id ?? '', row.requestId ?? '', msg.id])
    const previous = selected.get(key)
    if (!previous || output >= previous.output) {
      if (previous) result.delete(previous.index)
      selected.set(key, { index, output })
      result.add(index)
    }
  })
  return result
}

/** The model a Claude call is billed as: fast mode (`usage.speed: "fast"`) has its own rates,
 *  keyed `<model>-fast` in pricing.ts (a trailing date is dropped first, so the suffix stays where
 *  pricing.ts's own date stripping can't move it). */
export function claudeBilledModel(model: string, usage: Row | undefined): string {
  return model && usage?.speed === 'fast' ? `${stripDateSuffix(model)}-fast` : model
}

/** One advisor call inside a Claude response. */
export interface ClaudeAdvisorCall {
  model: string
  /** Uncached input. */
  input: number
  cacheRead: number
  cacheCreate: number
  cacheCreate1h: number
  output: number
}

/** The advisor calls a Claude response made: `usage.iterations` entries of type `advisor_message`,
 *  each with its own model and counts. The response's top-level counters cover only its own
 *  (`message`) iterations, so an advisor's usage is billed on top of them, at the advisor's model.
 *  A copy of a response with every top-level counter at zero (what auto-compact writes into the
 *  continued transcript, iterations kept) bills nothing, advisors included. */
export function claudeAdvisorCalls(usage: Row | undefined): ClaudeAdvisorCall[] {
  const iterations = usage?.iterations
  if (!Array.isArray(iterations)) return []
  const topLevel = num(usage!.input_tokens) + num(usage!.output_tokens) + num(usage!.cache_read_input_tokens) + num(usage!.cache_creation_input_tokens)
  if (topLevel === 0) return []
  const out: ClaudeAdvisorCall[] = []
  for (const it of iterations) {
    if (!it || typeof it !== 'object') continue
    const row = it as Row
    if (row.type !== 'advisor_message' || typeof row.model !== 'string' || !row.model) continue
    const cacheCreate = num(row.cache_creation_input_tokens)
    const call: ClaudeAdvisorCall = {
      model: row.model,
      input: num(row.input_tokens),
      cacheRead: num(row.cache_read_input_tokens),
      cacheCreate,
      cacheCreate1h: claudeOneHourCacheWrites(row, cacheCreate),
      output: num(row.output_tokens),
    }
    if (call.input + call.cacheRead + call.cacheCreate + call.output > 0) out.push(call)
  }
  return out
}
