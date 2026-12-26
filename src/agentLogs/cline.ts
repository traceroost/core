/**
 * Cline's saved tasks, best effort: `<IDE>/User/globalStorage/saoudrizwan.claude-dev/tasks/<task
 * id>/ui_messages.json` (the VS Code extension, in any VS Code-family IDE) and
 * `~/.cline/data/tasks/<task id>/ui_messages.json` (Cline's CLI). One JSON array per task,
 * rewritten as it grows:
 *
 *   [ { ts, type: 'say' | 'ask', say?: string, ask?: string, text?: string, partial? }, … ]
 *
 *   say 'task'             the opening prompt
 *   say 'user_feedback'    each later prompt
 *   say 'api_req_started'  text is JSON: { request, tokensIn, tokensOut, cacheWrites, cacheReads, cost }
 *   say|ask 'tool'         text is JSON: { tool: 'readFile' | 'editedExistingFile' | …, path }
 *   ask 'command'          a shell command
 *   say 'error', ask 'api_req_failed', ask 'mistake_limit_reached'
 *
 * The model is in the task's task_metadata.json (`model_usage[].model_id`), when there. The working
 * directory is in the first request's environment details ("# Current Working Directory (…)").
 * One trace per prompt. Every format claim here comes from Cline's source, not a capture on a real
 * machine; the fixtures are synthetic.
 */
import { addModel, countTool, ms, newTurn, num, str, type ParsedTurn } from './turn'

const READ_TOOLS = new Set(['readFile'])
const WRITE_TOOLS = new Set(['newFileCreated'])
const EDIT_TOOLS = new Set(['editedExistingFile', 'fileDeleted'])
const SEARCH_TOOLS = new Set(['listFilesTopLevel', 'listFilesRecursive', 'searchFiles', 'listCodeDefinitionNames'])
const CWD_RE = /# Current Working Directory \(([^)\n]+)\)/

function json(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.startsWith('{')) return {}
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

export interface ClineTask {
  turns: ParsedTurn[]
  workspace: string
}

/** `models` from task_metadata.json, oldest first, used as each turn's model by time. */
export function clineModels(metadata: Record<string, unknown> | null): Array<{ ts: number; model: string }> {
  const usage = metadata?.['model_usage']
  if (!Array.isArray(usage)) return []
  return usage
    .map(u => (u && typeof u === 'object' ? { ts: ms((u as Record<string, unknown>)['ts']), model: str((u as Record<string, unknown>)['model_id']) } : null))
    .filter((u): u is { ts: number; model: string } => u !== null && u.model !== '')
    .sort((a, b) => a.ts - b.ts)
}

export function parseClineTask(messages: unknown, taskId: string, models: Array<{ ts: number; model: string }> = []): ClineTask | null {
  if (!Array.isArray(messages)) return null
  const turns: ParsedTurn[] = []
  let workspace = ''
  let turn: ParsedTurn | null = null
  const span = taskId.slice(0, 8)
  const modelAt = (t: number) => {
    let m = ''
    for (const u of models) { if (u.ts <= t || !m) m = u.model; else break }
    return m
  }

  messages.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return
    const m = raw as Record<string, unknown>
    if (m['partial'] === true) return
    const at = ms(m['ts'])
    const kind = str(m['type']) === 'ask' ? str(m['ask']) : str(m['say'])
    const text = str(m['text'])
    const iso = at ? new Date(at).toISOString() : ''

    if (kind === 'task' || kind === 'user_feedback') {
      turn = newTurn(`ts:${at || i}`, at, text.trim())
      turns.push(turn)
      turn.timeline.push({ type: 'user_input', spanId: `log-u-cline-${span}-${i}`, label: 'User', durationMs: 0, isError: false, timestamp: iso, responseText: text })
      return
    }
    if (!turn) return
    const t: ParsedTurn = turn
    if (at > t.endMs) t.endMs = at

    if (kind === 'api_req_started') {
      const req = json(text)
      if (!workspace) workspace = CWD_RE.exec(str(req['request']))?.[1]?.trim() ?? ''
      const cacheRead = num(req['cacheReads'])
      const cacheCreate = num(req['cacheWrites'])
      const input = num(req['tokensIn'])
      t.input += input
      t.cacheRead += cacheRead
      t.cacheCreate += cacheCreate
      t.output += num(req['tokensOut'])
      t.peakContext = Math.max(t.peakContext, input + cacheRead + cacheCreate)
      t.llmCalls++
      addModel(t, modelAt(at))
      return
    }
    if (kind === 'tool') {
      const tool = json(text)
      const name = str(tool['tool'])
      // Cline says 'tool' for an auto-approved call and asks 'tool' for one that needs approval,
      // never both for one call, so each is one call (a refused ask included).
      if (!name) return
      countTool(t, name)
      const p = str(tool['path'])
      if (p) {
        if (READ_TOOLS.has(name)) t.filesRead.add(p)
        else if (WRITE_TOOLS.has(name)) { t.filesChanged.add(p); t.filesWritten.add(p) }
        else if (EDIT_TOOLS.has(name)) t.filesChanged.add(p)
        else if (SEARCH_TOOLS.has(name)) t.filesSearched.add(p)
      }
      t.timeline.push({ type: 'tool', spanId: `log-t-cline-${span}-${i}`, label: name, durationMs: 0, isError: false, timestamp: iso, toolInput: text.slice(0, 4000) })
      return
    }
    if (kind === 'command') {
      countTool(t, 'execute_command')
      t.timeline.push({ type: 'tool', spanId: `log-t-cline-${span}-${i}`, label: 'execute_command', durationMs: 0, isError: false, timestamp: iso, toolInput: text.slice(0, 4000) })
      return
    }
    if (kind === 'error' || kind === 'api_req_failed' || kind === 'mistake_limit_reached') {
      t.errors++
      t.timeline.push({ type: 'llm', spanId: `log-e-cline-${span}-${i}`, label: 'Error', durationMs: 0, isError: true, timestamp: iso, errorMessage: text.slice(0, 2000) })
      return
    }
    if ((kind === 'text' || kind === 'completion_result') && text.trim()) {
      t.timeline.push({ type: 'llm', spanId: `log-a-cline-${span}-${i}`, label: 'Response', durationMs: 0, isError: false, timestamp: iso, responseText: text })
    }
  })

  // Make paths absolute where the task's folder is known (Cline records them relative to it).
  if (workspace) {
    const abs = (p: string) => (/^([A-Za-z]:[\\/]|[\\/])/.test(p) ? p : `${workspace.replace(/[\\/]+$/, '')}/${p}`)
    for (const t of turns) {
      for (const key of ['filesRead', 'filesChanged', 'filesWritten', 'filesSearched'] as const) t[key] = new Set([...t[key]].map(abs))
    }
  }
  return { turns, workspace }
}
