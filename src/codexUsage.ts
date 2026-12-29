/**
 * Token usage in a Codex rollout, beyond the cumulative `token_count` totals the log reader sums:
 *
 *   - Forks and spawned subagents. A rollout whose `session_meta` names a parent
 *     (`payload.forked_from_id`, or `payload.source.subagent.thread_spawn.parent_thread_id`) starts
 *     with a copy of the parent's history, and its cumulative `total_token_usage` carries the
 *     parent's usage too. That copy is the parent's, already counted in the parent's own rollout.
 *     Codex 0.152 and later stamp `thread_settings_applied` and every `token_usage_record` with
 *     `payload.thread_id`, and a copy keeps its owner's id: the child's own usage starts at the
 *     first such line naming the child, once a line naming another thread came before it. A
 *     spawned subagent never inherits the parent's `token_usage_record` lines, so for one any
 *     record ends the copy. Without those markers, the child's leading calls are compared with
 *     the parent rollout's calls, and the run that repeats them is the copy.
 *   - Fast mode. `event_msg` `thread_settings_applied` sets `thread_settings.service_tier`:
 *     "priority" or "fast" (OpenAI renamed Priority processing Fast mode) bills the calls after it
 *     at the model's Fast mode rate. A settings line without the key keeps the tier before it.
 *   - Compaction. A `token_usage_record` whose `response_id` a `compacted` line names
 *     (`payload.compaction_response_id`) is the compaction request. A local compaction also writes
 *     an advancing `token_count` for it; a remote one doesn't, so its usage is in no total and is
 *     added here.
 *
 * Pure: parsed lines in, indexes and counts out.
 */

type Entry = Record<string, unknown>

export interface CodexUsage {
  input_tokens: number
  cached_input_tokens: number
  cache_write_input_tokens: number
  output_tokens: number
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** A usage object as Codex writes it (`input_tokens` includes the cached input and cache writes;
 *  `output_tokens` includes reasoning), or undefined when there is none. */
export function codexUsageOf(raw: unknown): CodexUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Entry
  return {
    input_tokens: num(r['input_tokens']),
    cached_input_tokens: num(r['cached_input_tokens']),
    cache_write_input_tokens: num(r['cache_write_input_tokens'] ?? r['cache_creation_input_tokens']),
    output_tokens: num(r['output_tokens']),
  }
}

const sameUsage = (a: CodexUsage | undefined, b: CodexUsage | undefined): boolean =>
  !!a && !!b && a.input_tokens === b.input_tokens && a.cached_input_tokens === b.cached_input_tokens
  && a.cache_write_input_tokens === b.cache_write_input_tokens && a.output_tokens === b.output_tokens

function subtract(a: CodexUsage, b: CodexUsage | undefined): CodexUsage {
  return {
    input_tokens: Math.max(0, a.input_tokens - (b?.input_tokens ?? 0)),
    cached_input_tokens: Math.max(0, a.cached_input_tokens - (b?.cached_input_tokens ?? 0)),
    cache_write_input_tokens: Math.max(0, a.cache_write_input_tokens - (b?.cache_write_input_tokens ?? 0)),
    output_tokens: Math.max(0, a.output_tokens - (b?.output_tokens ?? 0)),
  }
}

const isEmpty = (u: CodexUsage) => u.input_tokens + u.cached_input_tokens + u.cache_write_input_tokens + u.output_tokens === 0

/** One model call in a rollout: a `token_count` that advanced the totals (or carries a
 *  `last_token_usage` of its own when it has no total). */
export interface CodexCall {
  /** Line index. */
  index: number
  usage: CodexUsage
  /** The cumulative total after it, when the line has one. */
  total?: CodexUsage
}

/** Every call a rollout's `token_count` lines record, in order. A call's own usage is its
 *  `last_token_usage` when the cumulative total advanced, else the advance of the total itself; a
 *  line that repeats the previous total adds nothing (Codex writes some twice). */
export function codexCalls(parsed: readonly unknown[]): CodexCall[] {
  const out: CodexCall[] = []
  let previous: CodexUsage | undefined
  parsed.forEach((e, index) => {
    const entry = e as Entry | undefined
    if (!entry || entry['type'] !== 'event_msg') return
    const payload = entry['payload'] as Entry | undefined
    if (payload?.['type'] !== 'token_count') return
    const info = payload['info'] as Entry | undefined
    const total = codexUsageOf(info?.['total_token_usage'])
    const last = codexUsageOf(info?.['last_token_usage'])
    if (total && sameUsage(total, previous)) return
    const usage = total ? (last ?? subtract(total, previous)) : last
    if (total) previous = total
    if (!usage || isEmpty(usage)) return
    out.push({ index, usage, ...(total ? { total } : {}) })
  })
  return out
}

/** The parent a rollout was forked or spawned from, with the rollout's own id. */
export interface CodexFork {
  childId: string
  parentId: string
  /** A subagent spawned by the parent (thread_spawn), as opposed to a fork the user made. */
  spawned: boolean
}

export function codexFork(parsed: readonly unknown[]): CodexFork | null {
  for (const e of parsed) {
    const entry = e as Entry | undefined
    if (!entry || entry['type'] !== 'session_meta') continue
    const payload = (entry['payload'] ?? {}) as Entry
    const spawn = ((payload['source'] as Entry | undefined)?.['subagent'] as Entry | undefined)?.['thread_spawn'] as Entry | undefined
    const spawnedFrom = str(spawn?.['parent_thread_id'])
    const parentId = str(payload['forked_from_id']) || spawnedFrom
    return parentId ? { childId: str(payload['id']), parentId, spawned: spawnedFrom !== '' } : null
  }
  return null
}

/** The thread a `token_usage_record` or `thread_settings_applied` line names, '' when it names none;
 *  undefined for any other line. */
function markerThread(entry: Entry): { kind: 'record' | 'settings'; thread: string } | undefined {
  const payload = entry['payload'] as Entry | undefined
  if (entry['type'] === 'token_usage_record') return { kind: 'record', thread: str(payload?.['thread_id']) }
  if (entry['type'] === 'event_msg' && payload?.['type'] === 'thread_settings_applied') return { kind: 'settings', thread: str(payload['thread_id']) }
  return undefined
}

/** Where the child's own lines start according to the thread markers: the first marker naming the
 *  child after a marker naming another thread (for a spawned subagent, any usage record ends the
 *  copy). Undefined when the markers prove nothing. */
export function codexOwnStartByMarkers(parsed: readonly unknown[], fork: CodexFork): number | undefined {
  let foreign = false
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i] as Entry | undefined
    if (!entry) continue
    const m = markerThread(entry)
    if (!m) continue
    const own = fork.childId !== '' && m.thread === fork.childId
    if (own || (fork.spawned && m.kind === 'record' && (m.thread === '' || own))) {
      if (foreign || fork.spawned) return i
      return undefined
    }
    if (m.thread !== '') foreign = true
  }
  return undefined
}

/** How many of the child's leading calls repeat the parent's: the longest run at the start of
 *  `child` equal to the start of `parent`, or to a stretch ending where `parent` ends (a copy taken
 *  after the parent compacted its history). */
export function codexCopiedCalls(parent: readonly CodexUsage[], child: readonly CodexUsage[]): number {
  let prefix = 0
  while (prefix < parent.length && prefix < child.length && sameUsage(parent[prefix], child[prefix])) prefix++
  let suffix = 0
  for (let n = Math.min(parent.length, child.length); n > suffix; n--) {
    let ok = true
    for (let k = 0; k < n && ok; k++) ok = sameUsage(parent[parent.length - n + k], child[k])
    if (ok) { suffix = n; break }
  }
  return Math.max(prefix, suffix)
}

/** The line index where the child's own usage starts: after the copied parent history. 0 for a
 *  rollout that is no fork, or when nothing shows a copy (the parent rollout missing, no markers).
 *  The thread markers decide when they show the boundary; `parentCalls` (read only otherwise) gives
 *  the parent rollout's calls. */
export function codexOwnStart(parsed: readonly unknown[], fork: CodexFork | null, parentCalls: () => readonly CodexUsage[] | undefined): number {
  if (!fork) return 0
  const byMarkers = codexOwnStartByMarkers(parsed, fork)
  if (byMarkers !== undefined) return byMarkers
  const parent = parentCalls()
  if (!parent || parent.length === 0) return 0
  const calls = codexCalls(parsed)
  const copied = codexCopiedCalls(parent, calls.map(c => c.usage))
  return copied > 0 ? calls[copied - 1].index + 1 : 0
}

/** Whether each line runs in Fast mode: the tier the latest `thread_settings_applied` set. */
export function codexFastLines(parsed: readonly unknown[]): boolean[] {
  const out: boolean[] = []
  let fast = false
  for (const e of parsed) {
    const entry = e as Entry | undefined
    const payload = entry?.['payload'] as Entry | undefined
    if (entry?.['type'] === 'event_msg' && payload?.['type'] === 'thread_settings_applied') {
      const settings = payload['thread_settings'] as Entry | undefined
      if (settings && Object.prototype.hasOwnProperty.call(settings, 'service_tier')) {
        const tier = str(settings['service_tier']).toLowerCase()
        fast = tier === 'priority' || tier === 'fast'
      }
    }
    out.push(fast)
  }
  return out
}

/** A compaction request's usage that no `token_count` total includes (a remote compaction), at the
 *  line of its `token_usage_record`. */
export interface CodexCompactionCall {
  index: number
  usage: CodexUsage
}

export function codexCompactionCalls(parsed: readonly unknown[]): CodexCompactionCall[] {
  const markers = new Map<string, number>()
  const records = new Map<string, { index: number; usage: CodexUsage; thread?: CodexUsage }>()
  parsed.forEach((e, index) => {
    const entry = e as Entry | undefined
    if (!entry) return
    const payload = entry['payload'] as Entry | undefined
    if (entry['type'] === 'compacted') {
      const id = str(payload?.['compaction_response_id'])
      if (id && !markers.has(id)) markers.set(id, index)
    } else if (entry['type'] === 'token_usage_record') {
      const id = str(payload?.['response_id'])
      const usage = codexUsageOf(payload?.['usage'])
      if (id && usage && !isEmpty(usage) && !records.has(id)) records.set(id, { index, usage, thread: codexUsageOf(payload?.['thread_token_usage']) })
    }
  })
  if (markers.size === 0) return []
  const calls = codexCalls(parsed)
  const out: CodexCompactionCall[] = []
  for (const [id, record] of records) {
    const marker = markers.get(id)
    if (marker === undefined) continue
    const from = Math.min(marker, record.index), to = Math.max(marker, record.index)
    // A local compaction's advancing token_count between the record and the marker already counts it.
    const counted = calls.some(c => c.index > from && c.index < to
      && (sameUsage(c.usage, record.usage) || (record.thread !== undefined && sameUsage(c.total, record.thread))))
    if (!counted) out.push({ index: record.index, usage: record.usage })
  }
  return out.sort((a, b) => a.index - b.index)
}
