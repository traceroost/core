/**
 * Which MCP servers Claude Code has set up for a repo, by name only, so the Advisor can point out
 * the ones its traces never call (every set-up server's tool definitions ride along on every
 * request, used or not).
 *
 * Three places, the same ones Claude Code reads:
 *  - `<repo>/.mcp.json` → `mcpServers` (scope `project`: the repo's, shared with the team);
 *  - `~/.claude.json` → `projects[<repo>].mcpServers` (scope `local`: yours, for this repo);
 *  - `~/.claude.json` → `mcpServers` (scope `user`: yours, for every repo).
 *
 * Only the keys of those objects are kept. A server's command, URL, arguments and environment (which
 * can hold tokens) are never read into anything TraceRoost keeps, shows or sends.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export type McpScope = 'project' | 'local' | 'user'

export interface ConfiguredMcpServer {
  name: string
  scope: McpScope
}

function serverNames(obj: unknown): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.keys(obj).filter(k => k.length > 0 && k.length <= 200)
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** The servers set up for `workspace`, each name once. Where one name is set up in more than one
 *  place, Claude Code uses local over project over user, and so does this. Never throws. */
export function configuredMcpServers(workspace: string, home: string = os.homedir()): ConfiguredMcpServer[] {
  const out: ConfiguredMcpServer[] = []
  const seen = new Set<string>()
  const add = (names: string[], scope: McpScope) => {
    for (const name of names) {
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ name, scope })
    }
  }
  const user = readJson(path.join(home, '.claude.json'))
  const projects = user?.projects
  if (projects && typeof projects === 'object' && !Array.isArray(projects)) {
    const entry = (projects as Record<string, unknown>)[path.resolve(workspace)] ?? (projects as Record<string, unknown>)[workspace]
    add(serverNames((entry as Record<string, unknown> | undefined)?.mcpServers), 'local')
  }
  add(serverNames(readJson(path.join(workspace, '.mcp.json'))?.mcpServers), 'project')
  add(serverNames(user?.mcpServers), 'user')
  return out
}
