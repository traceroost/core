import * as assert from 'assert'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { LogReader } from '../logReader'
import { listingTimeline, parseListingContent, skillLoads, traceSkills, estTokens, readTraceSkills } from '../claudeSkills'
import { mergeCardsByKey } from '../claudeConversation'
import type { SessionSummaryCard } from '../summarizers/summarizerTypes'

// Synthetic lines in Claude Code's on-disk shape (2.1.x, seen on a real machine 2026-12-09, content
// replaced): a session-start `skill_listing` attachment, later additions with isInitial false, a
// `Skill` tool call, its "Launching skill" tool result, and the body as a meta user line whose
// sourceToolUseID names the call.
const SID = '7d2e3c9f-1a5b-4d44-8e3f-6b2c8d0f1a22'
let seq = 0
const uuid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`

function listing(ts: string, names: string[], initial = true, promptId?: string) {
  return {
    type: 'attachment', uuid: uuid(), sessionId: SID, cwd: '/work/repo', timestamp: ts, ...(promptId ? { promptId } : {}),
    attachment: {
      type: 'skill_listing', isInitial: initial, skillCount: names.length, names,
      content: names.map(n => `- ${n}: ${'x'.repeat(40)}`).join('\n'),
    },
  }
}
function prompt(ts: string, promptId: string) {
  return { type: 'user', uuid: uuid(), sessionId: SID, cwd: '/work/repo', timestamp: ts, promptId, message: { role: 'user', content: 'go' } }
}
function skillCall(ts: string, msgId: string, toolId: string, skill: string) {
  return {
    type: 'assistant', uuid: uuid(), sessionId: SID, timestamp: ts,
    message: { id: msgId, model: 'claude-sonnet-4-6', usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      content: [{ type: 'tool_use', id: toolId, name: 'Skill', input: { skill, args: 'redacted' } }] },
  }
}
function launched(ts: string, toolId: string, promptId: string) {
  return { type: 'user', uuid: uuid(), sessionId: SID, timestamp: ts, promptId, sourceToolUseID: toolId,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'Launching skill' }] } }
}
function body(ts: string, toolId: string, promptId: string, dir: string, chars: number) {
  const text = `Base directory for this skill: ${dir}\n\n${'y'.repeat(chars)}`
  return { type: 'user', uuid: uuid(), sessionId: SID, timestamp: ts, promptId, isMeta: true, sourceToolUseID: toolId,
    message: { role: 'user', content: [{ type: 'text', text }] } }
}
function reply(ts: string, msgId: string) {
  return { type: 'assistant', uuid: uuid(), sessionId: SID, timestamp: ts,
    message: { id: msgId, model: 'claude-sonnet-4-6', usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      content: [{ type: 'text', text: 'done' }] } }
}

suite('claudeSkills: the listing and loads in a Claude Code transcript', () => {
  test('parseListingContent: one entry per "- name: description" line, continuation lines added', () => {
    const m = parseListingContent('- alpha: does a thing\n- plug:beta: other\n  more of beta')
    assert.deepStrictEqual([...m.keys()], ['alpha', 'plug:beta'])
    assert.strictEqual(m.get('alpha'), '- alpha: does a thing'.length + 1)
    assert.strictEqual(m.get('plug:beta'), '- plug:beta: other'.length + 1 + '  more of beta'.length + 1)
  })

  test('listingTimeline: an initial listing replaces, a later one adds', () => {
    const lines = [prompt('t0', 'p1'), listing('t1', ['a', 'b']), listing('t2', ['c'], false), listing('t3', ['d'])]
    const tl = listingTimeline(lines)
    assert.strictEqual(tl[0], undefined)
    assert.deepStrictEqual([...tl[1]!.keys()], ['a', 'b'])
    assert.deepStrictEqual([...tl[2]!.keys()], ['a', 'b', 'c'])
    assert.deepStrictEqual([...tl[3]!.keys()], ['d'])
  })

  test('skillLoads: the body tokens and scope come from the meta line naming the call', () => {
    const lines = [
      skillCall('2026-12-01T10:00:01Z', 'm1', 'toolu_a', 'deploy'),
      launched('2026-12-01T10:00:02Z', 'toolu_a', 'p1'),
      body('2026-12-01T10:00:02Z', 'toolu_a', 'p1', '/work/repo/.claude/skills/deploy', 400),
      skillCall('2026-12-01T10:00:05Z', 'm2', 'toolu_b', 'vendor:docs'),
    ]
    const loads = skillLoads(lines, '/work/repo', '/home/dev')
    assert.strictEqual(loads.length, 2)
    assert.strictEqual(loads[0].name, 'deploy')
    assert.strictEqual(loads[0].scope, 'project')
    const bodyText = `Base directory for this skill: /work/repo/.claude/skills/deploy\n\n${'y'.repeat(400)}`
    assert.strictEqual(loads[0].tokens, estTokens(bodyText.length))
    // No body line: unknown, never 0.
    assert.strictEqual(loads[1].tokens, null)
    assert.strictEqual(loads[1].scope, 'plugin')
  })

  test('skillLoads: a plugin name wins over its directory; bundled and synced directories are not the developer\'s', () => {
    const lines = [
      skillCall('t1', 'm1', 'toolu_a', 'vendor:docs'), body('t1', 'toolu_a', 'p1', '/home/dev/.claude/skills/synced/abc/docs', 10),
      skillCall('t2', 'm2', 'toolu_b', 'charts'), body('t2', 'toolu_b', 'p1', '/tmp/bundled-skills/2.1.0/ff/charts', 10),
      skillCall('t3', 'm3', 'toolu_c', 'mine'), body('t3', 'toolu_c', 'p1', '/home/dev/.claude/skills/mine', 10),
    ]
    assert.deepStrictEqual(skillLoads(lines, '/work/repo', '/home/dev').map(l => l.scope), ['plugin', 'builtin', 'user'])
  })

  test('traceSkills: no listing in force is "not reported" (undefined), an empty one is reported', () => {
    const none = [prompt('t0', 'p1'), reply('t1', 'm1')]
    assert.strictEqual(traceSkills(listingTimeline(none), [0, 1], none, [], '/w', '/h'), undefined)
    const empty = [listing('t0', []), prompt('t1', 'p1')]
    const s = traceSkills(listingTimeline(empty), [1], [empty[1]], [], '/w', '/h')
    assert.deepStrictEqual(s, { available: [], descriptionTokens: 0, loads: [] })
  })

  test('the resolver decides project / user / builtin for a non-plugin name', () => {
    const lines = [listing('t0', ['mine', 'ours', 'shipped', 'acme:tool']), prompt('t1', 'p1')]
    const resolve = (n: string) => n === 'mine' ? 'user' as const : n === 'ours' ? 'project' as const : 'builtin' as const
    const s = traceSkills(listingTimeline(lines), [1], [lines[1]], [], '/w', '/h', resolve)!
    assert.deepStrictEqual(s.available.map(a => [a.name, a.scope]), [['acme:tool', 'plugin'], ['mine', 'user'], ['ours', 'project'], ['shipped', 'builtin']])
    assert.strictEqual(s.descriptionTokens, s.available.reduce((n, a) => n + a.descriptionTokens, 0))
  })

  test('readTraceSkills round-trips and rejects junk', () => {
    const v = { available: [{ name: 'a', descriptionTokens: 3, scope: 'user' }], descriptionTokens: 3, loads: [] }
    assert.deepStrictEqual(readTraceSkills(JSON.stringify(v)), v)
    assert.strictEqual(readTraceSkills('{"x":1}'), undefined)
    assert.strictEqual(readTraceSkills(null), undefined)
    assert.strictEqual(readTraceSkills('not json'), undefined)
  })

  test('mergeCardsByKey keeps the transcript\'s skills when the OTEL card wins', () => {
    const skills = { available: [], descriptionTokens: 0, loads: [] }
    const base = { sessionId: 'k', source: 'claude_code', timeline: [] } as unknown as SessionSummaryCard
    const [merged] = mergeCardsByKey([{ ...base, dataSource: 'otel', sourceRank: 3 }], [{ ...base, dataSource: 'log', sourceRank: 2, skills }])
    assert.strictEqual(merged.dataSource, 'otel')
    assert.deepStrictEqual(merged.skills, skills)
  })
})

suite('LogReader: skills on Claude Code cards', () => {
  let tmpDir: string
  setup(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceroost-claude-skills-')) })
  teardown(() => { fs.rmSync(tmpDir, { recursive: true, force: true }) })

  test('every turn gets the session\'s listing as it stood; a load is its own waterfall row', () => {
    const filePath = path.join(tmpDir, 'proj', `${SID}.jsonl`)
    const lines = [
      prompt('2026-12-01T10:00:00.000Z', 'p1'),
      listing('2026-12-01T10:00:00.001Z', ['alpha', 'beta'], true, 'p1'),
      skillCall('2026-12-01T10:00:01.000Z', 'm1', 'toolu_a', 'alpha'),
      launched('2026-12-01T10:00:02.000Z', 'toolu_a', 'p1'),
      body('2026-12-01T10:00:02.000Z', 'toolu_a', 'p1', '/elsewhere/alpha', 800),
      reply('2026-12-01T10:00:03.000Z', 'm2'),
      prompt('2026-12-01T10:05:00.000Z', 'p2'),
      listing('2026-12-01T10:05:00.001Z', ['gamma'], false, 'p2'),
      reply('2026-12-01T10:05:01.000Z', 'm3'),
    ]
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    const cards = new LogReader().parseFile(filePath, 'claude').map(r => r.card)
    assert.strictEqual(cards.length, 2)
    assert.deepStrictEqual(cards[0].skills!.available.map(a => a.name), ['alpha', 'beta'])
    assert.deepStrictEqual(cards[0].skills!.loads.map(l => l.name), ['alpha'])
    assert.ok((cards[0].skills!.loads[0].tokens ?? 0) > 200)
    assert.ok(cards[0].timeline.some(e => e.label === 'Skill: alpha'))
    // Turn 2 carries the session's listing plus its addition, and loads nothing.
    assert.deepStrictEqual(cards[1].skills!.available.map(a => a.name), ['alpha', 'beta', 'gamma'])
    assert.deepStrictEqual(cards[1].skills!.loads, [])
    // A skill load is a tool call, never an extra model call.
    assert.strictEqual(cards[0].totalLlmCalls, 2)
  })

  test('a transcript with no listing reports no skills (older Claude Code)', () => {
    const filePath = path.join(tmpDir, 'proj', `${SID}.jsonl`)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, [prompt('2026-12-01T10:00:00.000Z', 'p1'), reply('2026-12-01T10:00:01.000Z', 'm1')].map(l => JSON.stringify(l)).join('\n') + '\n')
    const [card] = new LogReader().parseFile(filePath, 'claude').map(r => r.card)
    assert.strictEqual(card.skills, undefined)
  })
})
