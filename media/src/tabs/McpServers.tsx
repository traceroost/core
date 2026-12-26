import { useEffect } from 'preact/hooks'
import { mcpServerUsage, UNUSED_MCP_MIN_TRACES, UNUSED_MCP_WINDOW_DAYS, type McpScope } from '../mcpUsage'
import { mcpServersByWorkspace } from './Instructions'
import { showLimitTraces } from './PlanLimits'
import { vscode, currentWorkspace } from '../state'
import type { SessionSummaryCard } from '../types'

const SCOPE_LABEL: Record<McpScope, string> = { project: 'Repo', local: 'Yours, this repo', user: 'Yours, every repo' }
const SCOPE_TIP: Record<McpScope, string> = {
  project: 'In the repo\'s .mcp.json: shared with everyone who works here.',
  local: 'Added with `claude mcp add` for this repo only (in ~/.claude.json).',
  user: 'Added with `claude mcp add --scope user`: set up for every repo (in ~/.claude.json).',
}

/** Advisor → Instruction files → MCP servers: each server Claude Code has set up for a repo, and how
 *  often its traces called it in the last UNUSED_MCP_WINDOW_DAYS days. A server never called still
 *  sends its tool definitions with every request. Names only: TraceRoost never reads a server's
 *  command, URL or environment. */
export function McpSection({ sessions }: { sessions: SessionSummaryCard[] }) {
  const workspace = currentWorkspace.value
  // The server list arrives with a repo's instruction files; ask for the open folder's.
  useEffect(() => {
    if (workspace !== null && vscode) vscode.postMessage({ type: 'getInstructionFiles', workspace })
  }, [workspace])

  const rows = mcpServerUsage(sessions, mcpServersByWorkspace.value)
  if (rows.length === 0) {
    return (
      <div class="empty-state" style="text-align:left">
        No MCP servers set up for Claude Code in the repos in view, or none listed yet. TraceRoost reads their names from each repo's .mcp.json and your ~/.claude.json.
      </div>
    )
  }
  const multiRepo = new Set(rows.map(r => r.workspace)).size > 1
  return (
    <div data-mcp-servers>
      <p style="margin:0 0 10px;font-size:12px">
        Every MCP server set up for a repo sends its tool definitions with each request, whether or not the agent calls it.
        Calls are counted over the last {UNUSED_MCP_WINDOW_DAYS} days of Claude Code traces; other agents aren't counted.
      </p>
      <div style="overflow-x:auto">
      <table class="tool-insights-table" style="min-width:520px">
        <thead>
          <tr>
            <th>Server</th>
            {multiRepo && <th>Repo</th>}
            <th title="Where it's set up, and so where to remove it">Set up</th>
            <th style="text-align:right" title="Claude Code traces in this repo in the window">Traces</th>
            <th style="text-align:right" title="Traces that called one of its tools">Called in</th>
            <th style="text-align:right" title="Tool calls in all">Calls</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={`${r.workspace}\u0000${r.name}`}>
              <td>
                {r.name}
                {r.calls === 0 && r.traces > 0 && (
                  <span style="margin-left:6px;font-size:10px;color:var(--warning, var(--muted))"
                    title={`Set up across ${r.traces} traces and called in none. At ${UNUSED_MCP_MIN_TRACES}+ traces this becomes a recommendation.`}>never called</span>
                )}
              </td>
              {multiRepo && <td>{r.workspace.split(/[\\/]/).pop()}</td>}
              <td title={SCOPE_TIP[r.scope]}>{SCOPE_LABEL[r.scope]}</td>
              <td class="right">{r.traces}</td>
              <td class="right">
                {r.tracesCalled > 0
                  ? <button type="button" class="link-btn" onClick={() => showLimitTraces(r.sessionIds, `calling the MCP server “${r.name}”`)}>{r.tracesCalled}</button>
                  : '0'}
              </td>
              <td class="right">{r.calls}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  )
}
