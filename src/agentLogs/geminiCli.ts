/**
 * Gemini CLI's saved sessions, best effort: `~/.gemini/tmp/<project hash>/chats/session-*.json`,
 * written by its chat recording service (one JSON document per session, rewritten as it grows),
 * and, from the versions that append instead, `session-*.jsonl` (and a subagent's
 * `chats/<parent session id>/<session id>.jsonl`): a first line with the session's metadata, then
 * one line per message written, a message written again (its tokens or tool results arriving)
 * repeating its `id`, `{ $set }` lines updating the metadata, and `{ $rewindTo }` / `{ $patch }`
 * lines editing the conversation (geminiSessionFromJsonl).
 *
 *   { sessionId, projectHash, startTime, lastUpdated,
 *     messages: [ { id, timestamp, type: 'user' | 'gemini' | 'info' | 'error' | 'warning',
 *                   content: string | Part[], model?, thoughts?: [...],
 *                   tokens?: { input, output, cached, thoughts, tool, total },
 *                   toolCalls?: [ { id, name, args, status, result?, timestamp } ] } ] }
 *
 * One trace per `user` message. Gemini's `input` count (promptTokenCount) includes the cached
 * part, so non-cached input is input − cached; `tool` (toolUsePromptTokenCount, the tool results
 * sent back to the model) is input too, counted apart from it; thinking is billed as output. Each
 * `gemini` message is one model call with its own model (Gemini CLI routes between Pro and Flash),
 * so each becomes a timeline entry priced on its own. The file has no working directory: it is
 * the project hash (SHA-256 of the project root), matched against the folders above the absolute
 * paths the agent's tools touched (geminiWorkspace).
 *
 * Every format claim here comes from Gemini CLI's source, not a capture on a real machine; the
 * fixtures are synthetic (README → Supported agents lists what a real capture must confirm).
 */
import * as crypto from 'crypto'
import * as path from 'path'
import { addModel, countTool, ms, newTurn, num, str, type ParsedTurn } from './turn'

const READ_TOOLS = new Set(['read_file', 'read_many_files'])
const WRITE_TOOLS = new Set(['write_file'])
const EDIT_TOOLS = new Set(['replace', 'edit'])
const SEARCH_TOOLS = new Set(['glob', 'search_file_content', 'grep', 'list_directory'])

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(p => (p && typeof p === 'object' ? str((p as Record<string, unknown>)['text']) : '')).join('')
  return ''
}

function toolPath(args: Record<string, unknown>): string {
  return str(args['absolute_path'] || args['file_path'] || args['path'])
}

export interface GeminiSession {
  sessionId: string
  projectHash: string
  turns: ParsedTurn[]
  /** Absolute paths the tools touched, for geminiWorkspace. */
  paths: string[]
}

export function parseGeminiSession(data: Record<string, unknown>, fallbackId: string): GeminiSession | null {
  const messages = data['messages']
  if (!Array.isArray(messages)) return null
  const sessionId = str(data['sessionId']) || fallbackId
  const turns: ParsedTurn[] = []
  const paths: string[] = []
  const span = sessionId.slice(0, 8)
  let turn: ParsedTurn | null = null
  let lastMs = ms(data['startTime'])

  messages.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return
    const m = raw as Record<string, unknown>
    const type = str(m['type'])
    const at = ms(m['timestamp']) || lastMs
    lastMs = at || lastMs
    const text = textOf(m['content'])
    if (type === 'user') {
      turn = newTurn(`msg:${str(m['id']) || i}`, at, text.trim())
      turns.push(turn)
      turn.timeline.push({ type: 'user_input', spanId: `log-u-gem-${span}-${i}`, label: 'User', durationMs: 0, isError: false, timestamp: at ? new Date(at).toISOString() : '', responseText: text })
      return
    }
    if (!turn) return
    const t: ParsedTurn = turn
    if (at > t.endMs) t.endMs = at
    if (type === 'error') {
      t.errors++
      t.timeline.push({ type: 'llm', spanId: `log-e-gem-${span}-${i}`, label: 'Error', durationMs: 0, isError: true, timestamp: at ? new Date(at).toISOString() : '', errorMessage: text.slice(0, 2000) })
      return
    }
    if (type !== 'gemini') return
    addModel(t, str(m['model']))
    const tokens = (m['tokens'] ?? {}) as Record<string, unknown>
    const cached = num(tokens['cached'])
    const input = num(tokens['input']) + num(tokens['tool'])
    const output = num(tokens['output']) + num(tokens['thoughts'])
    t.input += Math.max(0, input - cached)
    t.cacheRead += cached
    t.output += output
    t.peakContext = Math.max(t.peakContext, input)
    t.llmCalls++
    const calls = Array.isArray(m['toolCalls']) ? m['toolCalls'] as Array<Record<string, unknown>> : []
    for (const c of calls) {
      const name = str(c['name'])
      if (!name) continue
      countTool(t, name)
      const args = (c['args'] && typeof c['args'] === 'object' ? c['args'] : {}) as Record<string, unknown>
      const p = toolPath(args)
      if (p) {
        if (path.isAbsolute(p)) paths.push(p)
        if (READ_TOOLS.has(name)) t.filesRead.add(p)
        else if (WRITE_TOOLS.has(name)) { t.filesChanged.add(p); t.filesWritten.add(p) }
        else if (EDIT_TOOLS.has(name)) t.filesChanged.add(p)
        else if (SEARCH_TOOLS.has(name)) t.filesSearched.add(p)
      }
      const failed = str(c['status']) === 'error'
      if (failed) t.errors++
      t.timeline.push({
        type: 'tool', spanId: `log-t-gem-${span}-${i}-${str(c['id']).slice(0, 12)}`, label: name, durationMs: 0, isError: failed,
        timestamp: ms(c['timestamp']) ? new Date(ms(c['timestamp'])).toISOString() : '',
        toolInput: JSON.stringify(args).slice(0, 4000),
      })
    }
    if (text.trim() || input + output > 0) {
      const model = str(m['model'])
      t.timeline.push({
        type: 'llm', spanId: `log-a-gem-${span}-${i}`, label: 'Response', durationMs: 0, isError: false,
        timestamp: at ? new Date(at).toISOString() : '', ...(text.trim() ? { responseText: text } : {}),
        ...(model ? { model } : {}),
        ...(input + output > 0 ? { inputTokens: input, outputTokens: output, ...(cached ? { cacheReadTokens: cached } : {}) } : {}),
      })
    }
  })

  const end = Math.max(ms(data['lastUpdated']), lastMs)
  const last = turns[turns.length - 1]
  if (last && end > last.endMs) last.endMs = end
  return { sessionId, projectHash: str(data['projectHash']), turns, paths }
}

/** A JSONL session (see the top of this file) as the JSON document the older versions write: the
 *  metadata with every `$set` applied, and every message once, in the order first written, as last
 *  written. Rewound and removed messages stay: their model calls were made and billed. */
export function geminiSessionFromJsonl(text: string): Record<string, unknown> | null {
  let meta: Record<string, unknown> | null = null
  const byId = new Map<string, Record<string, unknown>>()
  const order: Array<string | Record<string, unknown>> = []
  const add = (m: Record<string, unknown>) => {
    const id = str(m['id'])
    if (!id) { order.push(m); return }
    if (!byId.has(id)) order.push(id)
    byId.set(id, m)
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let r: unknown
    try { r = JSON.parse(line) } catch { continue }
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const rec = r as Record<string, unknown>
    if ('$rewindTo' in rec || '$patch' in rec) continue
    if (rec['$set'] && typeof rec['$set'] === 'object') {
      const set = rec['$set'] as Record<string, unknown>
      if (Array.isArray(set['messages'])) for (const m of set['messages']) if (m && typeof m === 'object') add(m as Record<string, unknown>)
      const { messages: _m, ...rest } = set
      meta = { ...(meta ?? {}), ...rest }
      continue
    }
    if (typeof rec['id'] === 'string' && typeof rec['type'] === 'string') { add(rec); continue }
    if (typeof rec['sessionId'] === 'string') {
      const { messages, ...rest } = rec
      meta = { ...(meta ?? {}), ...rest }
      if (Array.isArray(messages)) for (const m of messages) if (m && typeof m === 'object') add(m as Record<string, unknown>)
    }
  }
  if (!meta && order.length === 0) return null
  return { ...(meta ?? {}), messages: order.map(o => (typeof o === 'string' ? byId.get(o) : o)) }
}

export const geminiProjectHash = (root: string): string => crypto.createHash('sha256').update(root).digest('hex')

/** The project root whose SHA-256 is `projectHash`, found among the folders above `paths`; '' if
 *  none matches (Gemini CLI hashes the root as it was given, so a symlinked path may not match). */
export function geminiWorkspace(projectHash: string, paths: readonly string[]): string {
  if (!/^[0-9a-f]{64}$/.test(projectHash)) return ''
  const seen = new Set<string>()
  for (const p of paths) {
    let dir = path.dirname(p)
    for (let i = 0; i < 40 && !seen.has(dir); i++) {
      seen.add(dir)
      if (geminiProjectHash(dir) === projectHash) return dir
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
  }
  return ''
}
