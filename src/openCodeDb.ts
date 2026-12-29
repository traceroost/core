/**
 * Reads OpenCode's `opencode.db` into one shape for both of its storage schemas:
 *
 *   v1 (OpenCode 1.x): `session`, `message` (data.role user|assistant), `part` (text, tool,
 *     step-finish, ...). An assistant message's `tokens` is overwritten by each step it makes, so
 *     it holds only the last step; each `step-finish` part holds its own step's tokens.
 *   v2 (OpenCode 2.0+, September 2026): `session_v2`, `session_message` (a `type` column; each
 *     assistant row is one model call), and from 2.3 `session_part` (a message's tool calls,
 *     earlier inline in its data.content). Upgrading keeps the v1 tables and copies sessions over
 *     one at a time, with the same message ids; new sessions are written to v2 only. A session in
 *     both is read from v2 alone (its v1 rows are not read at all): reading both and choosing per
 *     turn counted a turn the two schemas split differently twice. The copy keeps only a message's
 *     last-step tokens, as v1 itself recorded them.
 *
 * A v2 fork (`session_v2.fork_session_id`, `fork_boundary` { type: 'before' | 'through', messageID })
 * starts with copies of the parent's rows up to the boundary, under new ids but the same `seq`, and
 * its own counters start at zero. The copies are the parent's history, already read in the parent:
 * a fork's rows at or below the last copied `seq` are left out (when the parent's rows are gone, the
 * copies are the rows created before the fork itself).
 *
 * The Claude Agent provider (`model.providerID` 'claude-agent') runs Claude Code, which keeps its
 * own transcript of the same calls. Its content parts name that Claude Code session
 * (`native.sessionID`); with `claudeSessions` given, a row linked to one of them keeps its text and
 * tools but no calls, so the usage counts once, from the Claude Code transcript.
 *
 * Token conventions. v2 (and v1 from OpenCode's 2026-04 fix) stores input without the cache and
 * output without reasoning, so reasoning is added to output. Older v1 records stored output with
 * the reasoning already in it; their `tokens.total` (the provider's total) then equals input plus
 * cache plus output, and adding reasoning again would go past it.
 */

/** The subset of sql.js's Database this reads through. */
export interface OpenCodeSqlExec {
  exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>
}

export interface OpenCodeCall {
  /** Unique within the database: the message id, or the step-finish part's id. */
  id: string
  ts: number
  endTs: number
  model: string
  /** Uncached input. */
  input: number
  /** Output with reasoning. */
  output: number
  cacheRead: number
  cacheWrite: number
  label?: string
}

export interface OpenCodeTool {
  id: string
  ts: number
  name: string
  filePath: string | null
  inputJson: string | null
  output: string | null
  status: string | null
}

export interface OpenCodeMessage {
  id: string
  role: 'user' | 'assistant'
  /** v1: the user message an assistant message answers. */
  parentId: string
  created: number
  completed: number
  /** The model calls this message stands for (none for a user message, or a reply with no
   *  usage recorded). */
  calls: OpenCodeCall[]
  /** The message recorded token counts at all (an older v1 database records only session totals). */
  hasTokens: boolean
  /** A user message's prompt text. */
  text: string
  tools: OpenCodeTool[]
  /** v2: the assistant step ended the turn (any finish but tool calls), or an idle marker did. */
  endsTurn?: boolean
  /** v2: a prompt that arrived while its turn was still running joins that turn. */
  steered?: boolean
}

export interface OpenCodeSession {
  id: string
  parentId: string
  directory: string
  title: string
  timeCreated: number
  model: string
  /** The session row's own totals (output with reasoning), for a database whose messages carry none. */
  totals: { input: number; output: number; cacheRead: number; cacheWrite: number }
  messages: OpenCodeMessage[]
  schema: 'v1' | 'v2'
  /** v2: the session this one was forked from, and where. */
  fork?: { sessionId: string; type: 'before' | 'through'; messageId: string }
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : 0
  return Number.isFinite(n) && n > 0 ? n : 0
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const sqlList = (ids: string[]) => ids.map(id => `'${id.replace(/'/g, "''")}'`).join(',')
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined
const parseJson = (v: unknown): Record<string, unknown> | undefined => {
  if (typeof v !== 'string') return obj(v)
  try { return obj(JSON.parse(v)) } catch { return undefined }
}

/** Output with reasoning, without counting it twice (see the module comment). */
export function openCodeOutputTokens(t: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number; total?: number }): number {
  if (t.reasoning > 0 && (t.total ?? 0) > 0 && t.input + t.cacheRead + t.cacheWrite + t.output + t.reasoning > (t.total ?? 0)) return t.output
  return t.output + t.reasoning
}

function tokensOf(raw: unknown): { input: number; output: number; cacheRead: number; cacheWrite: number; present: boolean } {
  const t = obj(raw)
  if (!t) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, present: false }
  const cache = obj(t['cache'])
  const base = { input: num(t['input']), output: num(t['output']), reasoning: num(t['reasoning']), cacheRead: num(cache?.['read']), cacheWrite: num(cache?.['write']), total: num(t['total']) }
  return { input: base.input, output: openCodeOutputTokens(base), cacheRead: base.cacheRead, cacheWrite: base.cacheWrite, present: true }
}

function tableColumns(db: OpenCodeSqlExec, table: string): Set<string> {
  const have = new Set<string>()
  try { for (const row of db.exec(`PRAGMA table_info(${table})`)[0]?.values ?? []) have.add(String(row[1])) } catch { /* absent */ }
  return have
}

function rows(db: OpenCodeSqlExec, sql: string): Array<Record<string, unknown>> {
  const res = db.exec(sql)[0]
  if (!res) return []
  return res.values.map(v => Object.fromEntries(res.columns.map((c, i) => [c, v[i]])))
}

/** A tool's file argument: `filePath`. (Not `path`: grep's and glob's is the directory searched.) */
function toolFilePath(input: Record<string, unknown> | undefined): string | null {
  return strOrNull(input?.['filePath'])
}

function readSessionRows(db: OpenCodeSqlExec, table: 'session' | 'session_v2', schema: 'v1' | 'v2'): OpenCodeSession[] {
  const cols = tableColumns(db, table)
  if (!cols.has('id')) return []
  const col = (c: string, fallback = 'NULL') => (cols.has(c) ? c : fallback)
  return rows(db, `
    SELECT id, ${col('parent_id')} AS parent_id, ${col('directory', "''")} AS directory, ${col('title', "''")} AS title,
           ${col('time_created', '0')} AS time_created,
           ${cols.has('model') ? "json_extract(model, '$.id')" : 'NULL'} AS model_id,
           ${col('tokens_input', '0')} AS ti, ${col('tokens_output', '0')} AS tout, ${col('tokens_reasoning', '0')} AS tr,
           ${col('tokens_cache_read', '0')} AS tcr, ${col('tokens_cache_write', '0')} AS tcw,
           ${col('fork_session_id')} AS fork_session_id, ${col('fork_boundary')} AS fork_boundary
    FROM ${table}`).map((r): OpenCodeSession => ({
    id: str(r['id']),
    parentId: str(r['parent_id']),
    directory: str(r['directory']),
    title: str(r['title']),
    timeCreated: num(r['time_created']),
    model: str(r['model_id']),
    totals: { input: num(r['ti']), output: num(r['tout']) + num(r['tr']), cacheRead: num(r['tcr']), cacheWrite: num(r['tcw']) },
    messages: [],
    schema,
    ...forkOf(r),
  })).filter(s => s.id)
}

function forkOf(r: Record<string, unknown>): { fork?: OpenCodeSession['fork'] } {
  const sessionId = str(r['fork_session_id'])
  const boundary = parseJson(r['fork_boundary'])
  const type = str(boundary?.['type'])
  const messageId = str(boundary?.['messageID'])
  return sessionId && messageId && (type === 'before' || type === 'through') ? { fork: { sessionId, type, messageId } } : {}
}

/** The last `seq` each forked session copied from its parent (see the module comment). */
function copiedThrough(db: OpenCodeSqlExec, sessions: Map<string, OpenCodeSession>): Map<string, number> {
  const out = new Map<string, number>()
  const forks = [...sessions.values()].filter(s => s.fork)
  if (forks.length === 0) return out
  const parents = sqlList([...new Set(forks.map(s => s.fork!.sessionId))])
  const seqs = new Map<string, Array<{ id: string; seq: number }>>()
  try {
    for (const r of rows(db, `SELECT session_id, id, seq FROM session_message WHERE session_id IN (${parents}) ORDER BY seq`)) {
      const list = seqs.get(str(r['session_id'])) ?? []
      list.push({ id: str(r['id']), seq: Number(r['seq']) })
      seqs.set(str(r['session_id']), list)
    }
  } catch { return out }
  for (const s of forks) {
    const f = s.fork!
    const list = seqs.get(f.sessionId) ?? []
    const at = list.find(x => x.id === f.messageId)
    if (!at) continue
    const copied = f.type === 'through' ? at.seq : list.filter(x => x.seq < at.seq).pop()?.seq
    if (copied !== undefined && Number.isFinite(copied)) out.set(s.id, copied)
  }
  return out
}

function readV1Messages(db: OpenCodeSqlExec, sessions: Map<string, OpenCodeSession>): void {
  if (sessions.size === 0 || !tableColumns(db, 'message').has('data')) return
  const inList = sqlList([...sessions.keys()])
  const byId = new Map<string, OpenCodeMessage>()
  const modelOf = new Map<string, string>()
  for (const r of rows(db, `
      SELECT session_id, id, time_created AS row_created,
             json_extract(data,'$.role') AS role, json_extract(data,'$.parentID') AS parent_id,
             json_extract(data,'$.modelID') AS model_id,
             json_extract(data,'$.time.created') AS t_created, json_extract(data,'$.time.completed') AS t_completed,
             json_extract(data,'$.tokens') AS tokens
      FROM message WHERE session_id IN (${inList}) ORDER BY time_created ASC, rowid ASC`)) {
    const role = str(r['role'])
    if (role !== 'user' && role !== 'assistant') continue
    const s = sessions.get(str(r['session_id']))
    if (!s) continue
    const created = num(r['t_created']) || num(r['row_created'])
    const completed = num(r['t_completed'])
    const t = tokensOf(parseJson(r['tokens']))
    const m: OpenCodeMessage = {
      id: str(r['id']), role, parentId: str(r['parent_id']), created, completed,
      calls: [], hasTokens: t.present, text: '', tools: [],
    }
    const model = str(r['model_id']) || s.model
    modelOf.set(m.id, model)
    if (role === 'assistant' && t.present) {
      m.calls.push({ id: m.id, ts: created, endTs: completed, model, input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite })
    }
    s.messages.push(m)
    byId.set(m.id, m)
  }
  if (!tableColumns(db, 'part').has('data')) return
  const steps = new Map<string, OpenCodeCall[]>()
  let partRows: Array<Record<string, unknown>> = []
  try {
    partRows = rows(db, `
      SELECT id, message_id, time_created AS part_ts,
             json_extract(data,'$.type') AS type, json_extract(data,'$.text') AS text,
             json_extract(data,'$.tool') AS tool_name, json_extract(data,'$.callID') AS call_id,
             json_extract(data,'$.state.input') AS tool_input, substr(json_extract(data,'$.state.output'),1,2000) AS tool_output,
             json_extract(data,'$.state.status') AS tool_status, json_extract(data,'$.tokens') AS tokens
      FROM part WHERE session_id IN (${inList}) ORDER BY time_created ASC, rowid ASC`)
  } catch { return }
  for (const r of partRows) {
    const m = byId.get(str(r['message_id']))
    if (!m) continue
    const type = str(r['type'])
    const ts = num(r['part_ts'])
    if (type === 'text' && m.role === 'user' && !m.text && typeof r['text'] === 'string' && r['text']) m.text = r['text']
    else if (type === 'tool' && typeof r['tool_name'] === 'string' && r['tool_name']) {
      const inputJson = strOrNull(r['tool_input'])
      m.tools.push({
        id: str(r['call_id']) || `${m.id}#${m.tools.length}`, ts, name: r['tool_name'],
        filePath: toolFilePath(parseJson(inputJson)), inputJson,
        output: strOrNull(r['tool_output']), status: strOrNull(r['tool_status']),
      })
    } else if (type === 'step-finish' && m.role === 'assistant') {
      const t = tokensOf(parseJson(r['tokens']))
      if (!t.present) continue
      const list = steps.get(m.id) ?? []
      list.push({ id: str(r['id']), ts, endTs: ts, model: modelOf.get(m.id) ?? '', input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite })
      steps.set(m.id, list)
    }
  }
  // A message that made several steps: each step is a call (the message's own tokens are only
  // the last one's). One step is the message itself.
  for (const [id, list] of steps) {
    const m = byId.get(id)
    if (!m || list.length < 2) continue
    let start = m.created
    m.calls = list.map(c => {
      const call = { ...c, ts: start, endTs: c.endTs || start }
      start = call.endTs
      return call
    })
    m.hasTokens = true
  }
}

/** A step that finished to run tools continues its turn; any other finish (or none: aborted, or
 *  a copied record) ends it. */
const CONTINUES_TURN = new Set(['tool-calls', 'tool_calls'])

/** The Claude Code session a claude-agent content part names (see the module comment). */
function claudeSessionOf(part: unknown): string {
  const native = obj(obj(part)?.['native'])
  return str(native?.['sessionID']) || str(obj(native?.['claude-agent'])?.['sessionID'])
}

function readV2Messages(db: OpenCodeSqlExec, sessions: Map<string, OpenCodeSession>, claudeSessions?: ReadonlySet<string>): void {
  if (sessions.size === 0 || !tableColumns(db, 'session_message').has('data')) return
  const inList = sqlList([...sessions.keys()])
  const byId = new Map<string, OpenCodeMessage>()
  const lastOf = new Map<string, OpenCodeMessage>()
  const copied = copiedThrough(db, sessions)
  // claude-agent rows whose link to Claude Code is only in session_part (newer OpenCode).
  const unlinked = new Set<OpenCodeMessage>()
  const hasSeq = tableColumns(db, 'session_message').has('seq')
  for (const r of rows(db, `
      SELECT session_id, id, type, time_created AS row_created, ${hasSeq ? 'seq' : 'NULL'} AS seq, data
      FROM session_message WHERE session_id IN (${inList}) ORDER BY session_id, ${hasSeq ? 'seq' : 'rowid'}`)) {
    const s = sessions.get(str(r['session_id']))
    if (!s) continue
    // A fork's copy of its parent's history (see the module comment).
    if (s.fork) {
      const through = copied.get(s.id)
      if (through !== undefined ? Number(r['seq']) <= through : num(r['row_created']) > 0 && num(r['row_created']) < s.timeCreated) continue
    }
    const type = str(r['type'])
    const data = parseJson(r['data']) ?? {}
    const time = obj(data['time'])
    const created = num(time?.['created']) || num(r['row_created'])
    const completed = num(time?.['completed'])
    const id = str(r['id'])
    const prev = lastOf.get(s.id)
    if (type === 'idle') {
      if (prev) prev.endsTurn = true
      continue
    }
    if (type === 'user') {
      const m: OpenCodeMessage = {
        id, role: 'user', parentId: '', created, completed: 0, calls: [], hasTokens: false, text: str(data['text']), tools: [],
        steered: prev !== undefined && prev.role === 'assistant' && !prev.endsTurn,
      }
      s.messages.push(m)
      byId.set(id, m)
      lastOf.set(s.id, m)
      continue
    }
    if (type !== 'assistant' && type !== 'compaction') continue
    const t = tokensOf(data['tokens'])
    const model = str(obj(data['model'])?.['id']) || s.model
    const finish = str(data['finish'])
    const m: OpenCodeMessage = {
      id, role: 'assistant', parentId: '', created, completed, calls: [], hasTokens: t.present, text: '', tools: [],
      // A compaction runs inside a turn and never ends it.
      endsTurn: type === 'assistant' ? !CONTINUES_TURN.has(finish) : prev?.endsTurn ?? true,
    }
    if (t.present) {
      m.calls.push({ id, ts: created, endTs: completed, model, input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, ...(type === 'compaction' ? { label: 'Compaction' } : {}) })
    }
    if (type === 'assistant' && Array.isArray(data['content'])) for (const c of data['content']) addV2Tool(m, c, created)
    if (claudeSessions && str(obj(data['model'])?.['providerID']) === 'claude-agent' && m.calls.length > 0) {
      const content = Array.isArray(data['content']) ? data['content'] as unknown[] : []
      const linked = content.map(claudeSessionOf).find(Boolean)
      if (linked) { if (claudeSessions.has(linked)) m.calls = [] }
      else unlinked.add(m)
    }
    s.messages.push(m)
    byId.set(id, m)
    lastOf.set(s.id, m)
  }
  if (!tableColumns(db, 'session_part').has('data')) return
  try {
    for (const r of rows(db, `SELECT message_id, data FROM session_part WHERE session_id IN (${inList}) ORDER BY message_id, ordinal`)) {
      const m = byId.get(str(r['message_id']))
      if (!m) continue
      const part = parseJson(r['data'])
      addV2Tool(m, part, m.created)
      if (unlinked.has(m)) {
        const linked = claudeSessionOf(part)
        if (linked) {
          unlinked.delete(m)
          if (claudeSessions?.has(linked)) m.calls = []
        }
      }
    }
  } catch { /* table unreadable */ }
}

function addV2Tool(m: OpenCodeMessage, raw: unknown, fallbackTs: number): void {
  const c = obj(raw)
  if (!c || c['type'] !== 'tool' || typeof c['name'] !== 'string' || !c['name']) return
  const id = str(c['id']) || `${m.id}#${m.tools.length}`
  // A message rewritten after its tools moved to session_part holds them in both places.
  if (m.tools.some(t => t.id === id)) return
  const state = obj(c['state'])
  const input = obj(state?.['input'])
  const content = Array.isArray(state?.['content']) ? state['content'] as unknown[] : []
  const text = content.map(x => str(obj(x)?.['text'])).filter(Boolean).join('\n')
  const err = str(obj(state?.['error'])?.['message'])
  m.tools.push({
    id, ts: num(obj(c['time'])?.['created']) || fallbackTs, name: c['name'],
    filePath: toolFilePath(input), inputJson: input ? JSON.stringify(input) : null,
    output: (text || err).slice(0, 2000) || null, status: strOrNull(state?.['status']),
  })
}

/** Every session in the database, each read from one schema: v2 for a session that is there (new,
 *  or copied over), v1 for one that is only there. `claudeSessions`: the ids of the Claude Code
 *  transcripts read elsewhere, whose claude-agent rows here carry no calls (see the module comment). */
export function readOpenCodeDb(db: OpenCodeSqlExec, claudeSessions?: ReadonlySet<string>): OpenCodeSession[] {
  // Throws for a file that isn't a readable database, so the caller leaves it to be retried
  // (the table probes below treat any failure as an absent table).
  db.exec('SELECT count(*) FROM sqlite_master')
  const v2 = new Map(readSessionRows(db, 'session_v2', 'v2').map(s => [s.id, s]))
  const v1 = new Map(readSessionRows(db, 'session', 'v1').filter(s => !v2.has(s.id)).map(s => [s.id, s]))
  readV1Messages(db, v1)
  readV2Messages(db, v2, claudeSessions)
  return [...v2.values(), ...v1.values()]
}
