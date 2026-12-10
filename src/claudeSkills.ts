/**
 * Claude Code skills, read from its transcript (core plan 09, part 1). Two things are logged:
 *
 * - The **listing**: an `attachment` line of type `skill_listing` with `names`, `skillCount` and
 *   `content` (the "- name: description" text the model is sent with every request). The first one
 *   of a session has `isInitial: true`; later ones (`isInitial: false`) add skills that appeared
 *   mid-session. Every listed skill's description is sent on every request, loaded or not.
 * - A **load**: a `Skill` tool call (`input.skill`). The skill's body follows as a meta user line
 *   ("Base directory for this skill: <dir>…") whose `sourceToolUseID` names the call.
 *
 * Token counts here are estimates (characters / 4): the transcript records the text, not its
 * token count. Pure: parsed lines in, plain data out. Never leaves the machine as is; Cloud gets
 * only hashed ids and counts (cloud plan 06, owner's decision 2026-12-09).
 */

/** Where a skill comes from, which decides whether a developer can remove it: `project`
 *  (`<repo>/.claude/skills/`) and `user` (`~/.claude/skills/`) are theirs; `plugin` (a
 *  `plugin:name` skill, or one synced from the account into `~/.claude/skills/synced/`) and
 *  `builtin` (shipped with Claude Code: its `bundled-skills` directory, or on no disk path we
 *  know) are not. */
export type SkillScope = 'project' | 'user' | 'plugin' | 'builtin'

export interface SkillAvailable {
  name: string
  /** Estimated tokens of this skill's line in the listing: what it adds to every request. */
  descriptionTokens: number
  scope: SkillScope
}

export interface SkillLoad {
  name: string
  timestamp: string
  /** Estimated tokens of the body the load added, or null when its body line wasn't found. */
  tokens: number | null
  scope: SkillScope
}

/** One trace's skills. Absent on a card (not reported) when the agent logged no listing: never
 *  read as "no skills". */
export interface TraceSkills {
  /** The skills listed to the agent as of this turn, by name. */
  available: SkillAvailable[]
  /** Sum of `available[].descriptionTokens`: what the listing adds to each request of the turn. */
  descriptionTokens: number
  /** The turn's skill loads (subagents' included), in order. */
  loads: SkillLoad[]
}

/** Resolves a non-plugin skill's scope from disk: `project` when `<cwd>/.claude/skills/<name>`
 *  exists, `user` when `~/.claude/skills/<name>` does, else `builtin`. Injected so this module
 *  stays pure; logReader passes an fs-backed one. */
export type SkillScopeResolver = (name: string, cwd: string) => SkillScope

type Entry = Record<string, unknown>

const isEntry = (v: unknown): v is Entry => typeof v === 'object' && v !== null

/** Characters to estimated tokens. */
export function estTokens(chars: number): number {
  return Math.round(chars / 4)
}

const BODY_PREFIX = 'Base directory for this skill:'

/** "- name: description" lines → description characters per name. A line that doesn't start a
 *  new entry continues the one before it. */
export function parseListingContent(content: string): Map<string, number> {
  const out = new Map<string, number>()
  let current = ''
  for (const line of content.split('\n')) {
    const m = /^- ([^\s:][^\s]*?): /.exec(line) ?? /^- ([^\s]+?):$/.exec(line)
    if (m) {
      current = m[1]
      out.set(current, (out.get(current) ?? 0) + line.length + 1)
    } else if (current) {
      out.set(current, (out.get(current) ?? 0) + line.length + 1)
    }
  }
  return out
}

function listingOf(e: Entry): { initial: boolean; names: string[]; chars: Map<string, number> } | null {
  const a = e['attachment']
  if (e['type'] !== 'attachment' || !isEntry(a) || a['type'] !== 'skill_listing') return null
  if (e['isSidechain'] === true) return null
  const chars = parseListingContent(typeof a['content'] === 'string' ? a['content'] : '')
  const names = Array.isArray(a['names']) ? a['names'].filter((n): n is string => typeof n === 'string') : [...chars.keys()]
  return { initial: a['isInitial'] !== false, names, chars }
}

/** True when any line of the transcript carries a skill listing, i.e. this Claude Code build
 *  reports skills at all. */
export function hasSkillListing(parsed: unknown[]): boolean {
  return parsed.some(e => isEntry(e) && listingOf(e) !== null)
}

/**
 * The listing as it stood after each line: `listingAt(parsed)[i]` is the name → description
 * characters map in force once line `i` has been read (undefined before the first listing). An
 * initial listing replaces the map; a later one adds to it.
 */
export function listingTimeline(parsed: unknown[]): Array<Map<string, number> | undefined> {
  const out: Array<Map<string, number> | undefined> = new Array(parsed.length)
  let state: Map<string, number> | undefined
  for (let i = 0; i < parsed.length; i++) {
    const e = parsed[i]
    const l = isEntry(e) ? listingOf(e) : null
    if (l) {
      const next = l.initial || !state ? new Map<string, number>() : new Map(state)
      for (const n of l.names) next.set(n, l.chars.get(n) ?? 0)
      state = next
    }
    out[i] = state
  }
  return out
}

function scopeFromDir(name: string, dir: string, cwd: string, home: string): SkillScope | null {
  // A `plugin:name` skill is a plugin's whatever directory it was unpacked to (an account-synced
  // one lands under ~/.claude/skills/synced/).
  if (name.includes(':')) return 'plugin'
  const d = dir.replace(/\\/g, '/')
  if (/\/bundled-skills\//.test(d)) return 'builtin'
  if (/\/plugins\/|\/\.claude\/skills\/synced\//.test(d)) return 'plugin'
  if (cwd && d.startsWith(cwd.replace(/\\/g, '/').replace(/\/$/, '') + '/')) return 'project'
  if (home && d.startsWith(home.replace(/\\/g, '/').replace(/\/$/, '') + '/.claude/skills/')) return 'user'
  return null
}

export function scopeOf(name: string, cwd: string, resolve?: SkillScopeResolver): SkillScope {
  if (name.includes(':')) return 'plugin'
  return resolve ? resolve(name, cwd) : 'builtin'
}

/** The `Skill` tool calls in `lines`, each with its body's estimated tokens. */
export function skillLoads(lines: unknown[], cwd: string, home: string, resolve?: SkillScopeResolver): SkillLoad[] {
  const bodies = new Map<string, { chars: number; dir: string }>()
  for (const e of lines) {
    if (!isEntry(e) || e['type'] !== 'user' || typeof e['sourceToolUseID'] !== 'string') continue
    const c = (e['message'] as Entry | undefined)?.['content']
    const blocks = Array.isArray(c) ? c : typeof c === 'string' ? [{ type: 'text', text: c }] : []
    for (const b of blocks) {
      if (!isEntry(b) || b['type'] !== 'text' || typeof b['text'] !== 'string') continue
      if (!b['text'].startsWith(BODY_PREFIX)) continue
      const dir = b['text'].slice(BODY_PREFIX.length).split('\n')[0].trim()
      const prev = bodies.get(e['sourceToolUseID'])
      bodies.set(e['sourceToolUseID'], { chars: (prev?.chars ?? 0) + b['text'].length, dir: prev?.dir || dir })
    }
  }
  const loads: SkillLoad[] = []
  for (const e of lines) {
    if (!isEntry(e) || e['type'] !== 'assistant') continue
    const content = (e['message'] as Entry | undefined)?.['content']
    if (!Array.isArray(content)) continue
    for (const b of content) {
      if (!isEntry(b) || b['type'] !== 'tool_use' || b['name'] !== 'Skill') continue
      const input = isEntry(b['input']) ? b['input'] : {}
      const name = typeof input['skill'] === 'string' ? input['skill'].trim() : ''
      if (!name) continue
      const body = typeof b['id'] === 'string' ? bodies.get(b['id']) : undefined
      const scope = (body && scopeFromDir(name, body.dir, cwd, home)) || scopeOf(name, cwd, resolve)
      loads.push({
        name,
        timestamp: typeof e['timestamp'] === 'string' ? e['timestamp'] : '',
        tokens: body ? estTokens(body.chars) : null,
        scope,
      })
    }
  }
  return loads
}

/**
 * One turn's skills: the listing as of the turn's last line, plus the loads in its own lines and
 * its subagents'. Undefined when no listing was in force by then (an older Claude Code, or a turn
 * read before its session's listing): "not reported", never "none".
 */
export function traceSkills(
  timeline: Array<Map<string, number> | undefined>,
  turnIndices: number[],
  turnLines: unknown[],
  subagentLines: unknown[][],
  cwd: string,
  home: string,
  resolve?: SkillScopeResolver,
): TraceSkills | undefined {
  const last = turnIndices.length > 0 ? turnIndices[turnIndices.length - 1] : -1
  const listing = last >= 0 ? timeline[last] : undefined
  if (!listing) return undefined
  const available: SkillAvailable[] = [...listing.entries()]
    .map(([name, chars]) => ({ name, descriptionTokens: estTokens(chars), scope: scopeOf(name, cwd, resolve) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const loads = [turnLines, ...subagentLines].flatMap(ls => skillLoads(ls, cwd, home, resolve))
  loads.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  return { available, descriptionTokens: available.reduce((s, a) => s + a.descriptionTokens, 0), loads }
}

/** Card / DB round trip: a stored JSON string → TraceSkills, or undefined when absent or bad. */
export function readTraceSkills(raw: unknown): TraceSkills | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const v = JSON.parse(raw) as TraceSkills
    if (!v || !Array.isArray(v.available) || !Array.isArray(v.loads)) return undefined
    return v
  } catch { return undefined }
}
