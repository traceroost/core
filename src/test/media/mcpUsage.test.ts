import * as assert from 'assert'
import { mcpServerUsage, unusedMcpServers, toolPrefix, UNUSED_MCP_MIN_TRACES } from '../../../media/src/mcpUsage'
import { getCostSavingActions } from '../../../media/src/costSavingActions'
import type { SessionSummaryCard } from '../../../media/src/types'
import { makeCard } from './fixtures'

const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const day = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const WS = '/work/repo'

function traces(n: number, f: (i: number) => Partial<SessionSummaryCard> = () => ({})): SessionSummaryCard[] {
  return Array.from({ length: n }, (_, i) => makeCard({ sessionId: `s${i}`, source: 'claude_code', workspace: WS, startTime: day(1), totalLlmCalls: 4, inputTokens: 40_000, ...f(i) }))
}

suite('mcpUsage: set-up servers against Claude Code traces', () => {
  test('toolPrefix spells a server the way Claude Code names its tools', () => {
    assert.strictEqual(toolPrefix('linear'), 'mcp__linear__')
    assert.strictEqual(toolPrefix('my.server'), 'mcp__my_server__')
  })

  test('counts calls and the traces that made them', () => {
    const cards = traces(3, i => ({ toolCounts: (i === 0 ? { mcp__linear__list_issues: 2, Read: 4 } : { Read: 1 }) as Record<string, number> }))
    const [linear, github] = mcpServerUsage(cards, { [WS]: [{ name: 'linear', scope: 'project' }, { name: 'github', scope: 'user' }] }, NOW)
    assert.strictEqual(linear.calls, 2)
    assert.strictEqual(linear.tracesCalled, 1)
    assert.deepStrictEqual(linear.sessionIds, ['s0'])
    assert.strictEqual(linear.traces, 3)
    assert.strictEqual(github.calls, 0)
  })

  test('leaves out other agents, other repos and traces older than the window', () => {
    const cards = [
      ...traces(2),
      makeCard({ sessionId: 'codex', source: 'codex', workspace: WS, startTime: day(1) }),
      makeCard({ sessionId: 'other', source: 'claude_code', workspace: '/elsewhere', startTime: day(1) }),
      makeCard({ sessionId: 'old', source: 'claude_code', workspace: WS, startTime: day(45) }),
    ]
    const [row] = mcpServerUsage(cards, { [WS]: [{ name: 'linear', scope: 'project' }] }, NOW)
    assert.strictEqual(row.traces, 2)
  })

  test('a server is called unused only after enough traces', () => {
    const servers = { [WS]: [{ name: 'linear', scope: 'project' as const }] }
    assert.strictEqual(unusedMcpServers(mcpServerUsage(traces(UNUSED_MCP_MIN_TRACES - 1), servers, NOW)).length, 0)
    assert.strictEqual(unusedMcpServers(mcpServerUsage(traces(UNUSED_MCP_MIN_TRACES), servers, NOW)).length, 1)
  })

  test('an unused server becomes an Advisor action, and none without server data', () => {
    const cards = traces(UNUSED_MCP_MIN_TRACES)
    assert.ok(!getCostSavingActions(cards, WS, null, NOW).some(a => a.kind === 'unused_mcp'))
    const actions = getCostSavingActions(cards, WS, null, NOW, { [WS]: [{ name: 'linear', scope: 'project' }] })
    assert.ok(actions.some(a => a.kind === 'unused_mcp'))
  })
})
