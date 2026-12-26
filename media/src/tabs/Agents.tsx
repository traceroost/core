import { sessionSummary, timeRange } from '../state'
import { formatMs, formatCompact, getAgentColorVar } from '../utils'
import { oneShotRate, avgEditsPerFile } from '../sessionMetrics'
import type { SessionSummaryCard } from '../types'

export function computeStats(sessions: SessionSummaryCard[]) {
  let totalInput = 0, totalOutput = 0, totalCache = 0, totalCacheRead = 0
  let totalLlm = 0, totalTools = 0, ttftSum = 0, ttftCount = 0, durSum = 0
  let filesConsidered = 0, oneShotFiles = 0, totalEdits = 0
  const toolCounts: Record<string, number> = {}
  sessions.forEach(s => {
    totalInput += s.inputTokens ?? 0
    totalOutput += s.outputTokens ?? 0
    totalCache += (s.cacheReadTokens ?? 0) + (s.cacheCreateTokens ?? 0)
    totalCacheRead += s.cacheReadTokens ?? 0
    totalLlm += s.totalLlmCalls ?? 0
    totalTools += s.totalToolCalls ?? 0
    durSum += s.durationMs ?? 0
    Object.keys(s.toolCounts ?? {}).forEach(t => {
      toolCounts[t] = (toolCounts[t] ?? 0) + s.toolCounts[t]
    })
    ;(s.timeline ?? []).forEach(e => {
      if (e.type === 'llm' && e.ttft) { ttftSum += e.ttft; ttftCount++ }
    })
    if (s.oneShotStats) {
      filesConsidered += s.oneShotStats.filesConsidered
      oneShotFiles += s.oneShotStats.oneShotFiles
      totalEdits += s.oneShotStats.totalEdits
    }
  })
  // File-level aggregate, not an average of per-session rates — a 1-file session shouldn't
  // weigh the same as a 20-file session. Same MIN_FILES_FOR_RATE gate as the per-session display.
  const oneShot = oneShotRate({ filesConsidered, oneShotFiles })
  const editsPerFile = avgEditsPerFile({ filesConsidered, totalEdits })
  return {
    sessions: sessions.length,
    totalInput, totalOutput, totalCache, totalLlm, totalTools,
    avgTtft: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : 0,
    avgDuration: sessions.length > 0 ? Math.round(durSum / sessions.length) : 0,
    // Numerator is cache *reads* only — cache creation is a write, not a hit. Denominator
    // (totalInput) already includes read+create tokens (see logReader's totalContext), so this
    // stays a proper 0–1 rate instead of double-counting creates and skewing toward 100%.
    cacheHitRate: totalInput > 0 ? totalCacheRead / totalInput : 0,
    toolCounts,
    oneShotRate: oneShot,
    avgEditsPerFile: editsPerFile,
    oneShotFilesConsidered: filesConsidered,
  }
}

type Stats = ReturnType<typeof computeStats>

function KV({ k, v, accent }: { k: string; v: string | number; accent: string }) {
  return (
    <div style="padding:5px 8px;background:var(--panel-bg);border-radius:4px">
      <div style={'font-size:18px;font-weight:bold;color:' + accent}>{v}</div>
      <div style="font-size:var(--fs-xs);color:var(--muted)">{k}</div>
    </div>
  )
}

function AgentCol({ label, accent, stats }: { label: string; accent: string; stats: Stats }) {
  const topTools = Object.keys(stats.toolCounts)
    .sort((a, b) => stats.toolCounts[b] - stats.toolCounts[a])
    .slice(0, 8)

  return (
    <div style="border:1px solid var(--border);border-radius:6px;padding:12px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
        <span style={'width:10px;height:10px;border-radius:50%;background:' + accent + ';display:inline-block'} />
        <strong style="font-size:13px">{label}</strong>
      </div>
      {stats.sessions === 0 ? (
        <div class="empty-state" style="font-size:12px;padding:12px 0">No {label} traces in this time range</div>
      ) : (
        <>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px">
            <KV k="Traces" v={stats.sessions} accent={accent} />
            <KV k="Turns" v={stats.totalLlm} accent={accent} />
            <KV k="Input Tokens" v={formatCompact(stats.totalInput)} accent={accent} />
            <KV k="Output Tokens" v={formatCompact(stats.totalOutput)} accent={accent} />
            {stats.totalCache > 0 && <KV k="Cache Tokens" v={formatCompact(stats.totalCache)} accent={accent} />}
            {stats.totalCache > 0 && <KV k="Cache Hit Rate" v={(stats.cacheHitRate * 100).toFixed(0) + '%'} accent={accent} />}
            {stats.avgTtft > 0 && <KV k="Avg TTFT" v={formatMs(stats.avgTtft)} accent={accent} />}
            <KV k="Avg Duration" v={formatMs(stats.avgDuration)} accent={accent} />
            <KV k="Total Tools" v={stats.totalTools} accent={accent} />
          </div>
          {topTools.length > 0 && (
            <>
              <div style="font-size:var(--fs-xs);color:var(--muted);font-weight:600;margin-bottom:5px;text-transform:uppercase">Top Tools</div>
              <div style="display:flex;flex-wrap:wrap;gap:4px">
                {topTools.map(t => (
                  <span key={t} style="padding:2px 7px;background:var(--panel-bg);border-radius:3px;font-size:11px">
                    {t} <span style={'color:' + accent}>{stats.toolCounts[t]}</span>
                  </span>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

export function Agents() {
  // Show all agent types side-by-side — ignore the agent filter (it's hidden on this tab)
  // and apply only the time range filter so the comparison is meaningful.
  const range = timeRange.value
  const raw = sessionSummary.value?.sessions ?? []
  const allSessions = (range.preset === 'all')
    ? raw
    : raw.filter(s => {
        if (!s.startTime) return false
        const ms = new Date(s.startTime).getTime()
        return ms >= (range.since ?? 0) && ms <= (range.until ?? Date.now())
      })
  if (!allSessions.length) {
    return <div id="agents-content"><div class="empty-state">No traces recorded yet. Run Copilot, Claude, Codex, OpenCode, Cursor or Antigravity to record one</div></div>
  }

  const copStats = computeStats(allSessions.filter(s => s.source === 'copilot'))
  const cldStats = computeStats(allSessions.filter(s => s.source === 'claude_code'))
  const cdxStats = computeStats(allSessions.filter(s => s.source === 'codex'))
  const ocStats  = computeStats(allSessions.filter(s => s.source === 'opencode'))
  const curStats = computeStats(allSessions.filter(s => s.source === 'cursor'))
  const agyStats = computeStats(allSessions.filter(s => s.source === 'antigravity'))
  const gemStats = computeStats(allSessions.filter(s => s.source === 'gemini'))
  const clnStats = computeStats(allSessions.filter(s => s.source === 'cline'))

  return (
    <div id="agents-content">
      <div style="display:grid;grid-template-columns:repeat(4, minmax(0, 1fr));gap:12px;margin-bottom:14px">
        <AgentCol label="GitHub Copilot" accent={getAgentColorVar('copilot')} stats={copStats} />
        <AgentCol label="Claude" accent={getAgentColorVar('claude_code')} stats={cldStats} />
        <AgentCol label="Codex" accent={getAgentColorVar('codex')} stats={cdxStats} />
        <AgentCol label="OpenCode" accent={getAgentColorVar('opencode')} stats={ocStats} />
        <AgentCol label="Cursor" accent={getAgentColorVar('cursor')} stats={curStats} />
        <AgentCol label="Antigravity" accent={getAgentColorVar('antigravity')} stats={agyStats} />
        <AgentCol label="Gemini CLI" accent={getAgentColorVar('gemini')} stats={gemStats} />
        <AgentCol label="Cline" accent={getAgentColorVar('cline')} stats={clnStats} />
      </div>
    </div>
  )
}
