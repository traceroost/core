import { rangedSessions } from '../state'
import { getAgentColorVar, getAgentSourceLabel } from '../utils'
import { LogIngestionNote } from './IngestionNote'
import type { SessionSummaryCard } from '../types'
import { TOOL_BARS, toolBars } from '../toolBars'

// ── Shared ranked-bar chart (used by Tools tab and Sessions detail) ────────────
//
// Was a donut with a slice per tool: a dozen or more slices of close sizes can't be compared by
// angle, and each slice took a colour by its rank from a palette that repeated past its length and
// shifted whenever a filter changed the order. One series, so one colour; length carries the
// comparison, the count and share are printed on every bar, and the table below is the full list.

export function ToolsChart({ sessions }: { sessions: SessionSummaryCard[] }) {
  const counts: Record<string, number> = {}
  const toolAgents: Record<string, Record<string, boolean>> = {}

  sessions.forEach(sess => {
    Object.entries(sess.toolCounts ?? {}).forEach(([tool, count]) => {
      counts[tool] = (counts[tool] ?? 0) + count
      if (!toolAgents[tool]) toolAgents[tool] = {}
      toolAgents[tool][sess.source] = true
    })
  })

  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1])

  if (entries.length === 0) {
    const allLog = sessions.length > 0 && sessions.every(s => s.dataSource === 'log')
    return (
      <div class="empty-state">
        No tool calls recorded for this session
        {allLog && <LogIngestionNote feature="tool call" />}
      </div>
    )
  }

  const total = entries.reduce((sum, e) => sum + e[1], 0)
  const bars = toolBars(entries)
  const max = Math.max(...bars.map(b => b.count), 1)
  const pctText = (n: number) => `${(n / total * 100).toFixed(1)}%`

  return (
    <div>
      <div class="tool-bars" role="img"
        aria-label={`Tool calls, ${total} in total: ${bars.map(b => `${b.name} ${b.count} (${pctText(b.count)})`).join(', ')}. The table below lists every tool.`}>
        <div class="tool-bars-head">{total} tool call{total === 1 ? '' : 's'}{entries.length > TOOL_BARS ? `, top ${TOOL_BARS} of ${entries.length} tools` : ''}</div>
        {bars.map(b => (
          <div key={b.name} class={'tool-bar-row' + (b.other ? ' other' : '')}>
            <span class="tool-bar-name" title={b.name}>{b.name}</span>
            <span class="tool-bar-track">
              <span class="tool-bar-fill" style={`width:${Math.max(1, (b.count / max) * 100).toFixed(1)}%`} />
            </span>
            <span class="tool-bar-value">{b.count} <span class="tool-bar-pct">{pctText(b.count)}</span></span>
          </div>
        ))}
      </div>

      <table class="tool-insights-table" style="margin-top:16px">
        <thead>
          <tr><th>Tool</th><th>Calls</th><th>%</th><th>Agents</th></tr>
        </thead>
        <tbody>
          {entries.map(([name, callCount]) => {
            const agents = toolAgents[name] ? Object.keys(toolAgents[name]) : []
            return (
              <tr key={name}>
                <td>{name}</td>
                <td class="right">{callCount}</td>
                <td class="right">{(callCount / total * 100).toFixed(1)}%</td>
                <td>
                  {agents.map(a => (
                    <span key={a} style={'display:inline-block;width:8px;height:8px;border-radius:50%;background:' + getAgentColorVar(a) + ';vertical-align:middle;margin-right:4px'} title={getAgentSourceLabel(a)} />
                  ))}
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td><strong>Total</strong></td>
            <td class="right"><strong>{total}</strong></td>
            <td /><td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

// ── Full Tools tab (aggregates all ranged sessions) ───────────────────────────

export function Tools() {
  const sessions = rangedSessions.value

  if (sessions.length === 0) {
    return <div id="tools-content"><div class="empty-state">No agent traces recorded. Start a Copilot, Claude, Codex, OpenCode, or Cursor run</div></div>
  }

  return (
    <div id="tools-content">
      <h3 style="margin:0 0 16px;font-size:13px;color:var(--muted)">TOOL CALL DISTRIBUTION</h3>
      <ToolsChart sessions={sessions} />
    </div>
  )
}
