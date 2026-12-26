/**
 * MCP servers set up for a repo against the Claude Code traces that ran there: which servers the
 * agent called and which it never did. Every set-up server's tool definitions are sent with every
 * request, called or not, so a server that is never called costs on every turn for nothing.
 *
 * The server list comes from the host (src/mcpConfig.ts: names and scope only). Calls are counted
 * from each trace's tool counts, where Claude Code names an MCP tool `mcp__<server>__<tool>`.
 * Claude Code traces only: other agents name MCP tools their own way, and are left out rather than
 * counted as "never called".
 */
import type { SessionSummaryCard } from './types'

export type McpScope = 'project' | 'local' | 'user'
export interface McpServerRef { name: string; scope: McpScope }

/** Same window and floor as unused skills (skills.ts): a quiet month or a new server isn't evidence. */
export const UNUSED_MCP_WINDOW_DAYS = 30
export const UNUSED_MCP_MIN_TRACES = 20

export interface McpServerRow extends McpServerRef {
  workspace: string
  /** Claude Code traces in this repo in the window, and how many called this server. */
  traces: number
  tracesCalled: number
  calls: number
  /** Traces that called it, for "show these traces". */
  sessionIds: string[]
  /** Every Claude Code trace in this repo in the window: the requests its tool definitions rode along on. */
  traceIds: string[]
}

/** How Claude Code spells a server in a tool name: anything but letters, digits, `_` and `-` becomes `_`. */
export function toolPrefix(server: string): string {
  return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__`
}

export function mcpServerUsage(
  sessions: SessionSummaryCard[],
  serversByWorkspace: Record<string, McpServerRef[] | undefined>,
  nowMs = Date.now(),
): McpServerRow[] {
  const since = nowMs - UNUSED_MCP_WINDOW_DAYS * 86_400_000
  const rows: McpServerRow[] = []
  for (const [workspace, servers] of Object.entries(serversByWorkspace)) {
    if (!servers || servers.length === 0) continue
    const traces = sessions.filter(s => s.source === 'claude_code' && s.workspace === workspace && (Date.parse(s.startTime) || 0) >= since)
    for (const server of servers) {
      const prefix = toolPrefix(server.name)
      let calls = 0
      const ids: string[] = []
      for (const s of traces) {
        const n = Object.entries(s.toolCounts ?? {}).reduce((sum, [tool, c]) => (tool.startsWith(prefix) ? sum + (c || 0) : sum), 0)
        if (n > 0) { calls += n; ids.push(s.sessionId) }
      }
      rows.push({ ...server, workspace, traces: traces.length, tracesCalled: ids.length, calls, sessionIds: ids, traceIds: traces.map(s => s.sessionId) })
    }
  }
  return rows
}

/** Servers never called across at least UNUSED_MCP_MIN_TRACES Claude Code traces in their repo. */
export function unusedMcpServers(rows: McpServerRow[]): McpServerRow[] {
  return rows.filter(r => r.calls === 0 && r.traces >= UNUSED_MCP_MIN_TRACES)
}
