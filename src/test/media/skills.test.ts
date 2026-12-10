import * as assert from 'assert'
import { skillUsage, unusedSkills, UNUSED_SKILL_MIN_TRACES } from '../../../media/src/skills'
import { getCostSavingActions } from '../../../media/src/costSavingActions'
import type { SessionSummaryCard, TraceSkills } from '../../../media/src/types'
import { makeCard } from './fixtures'

const NOW = Date.parse('2026-12-09T12:00:00.000Z')
const day = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

function skills(available: Array<[string, TraceSkills['available'][number]['scope'], number]>, loads: Array<[string, number | null]> = []): TraceSkills {
  const a = available.map(([name, scope, descriptionTokens]) => ({ name, scope, descriptionTokens }))
  return {
    available: a,
    descriptionTokens: a.reduce((n, x) => n + x.descriptionTokens, 0),
    loads: loads.map(([name, tokens]) => ({ name, tokens, timestamp: '', scope: a.find(x => x.name === name)?.scope ?? 'builtin' })),
  }
}
function traces(n: number, f: (i: number) => Partial<SessionSummaryCard>): SessionSummaryCard[] {
  return Array.from({ length: n }, (_, i) => makeCard({ sessionId: `s${i}`, startTime: day(1), totalLlmCalls: 4, inputTokens: 40_000, ...f(i) }))
}

suite('skills: usage across traces', () => {
  test('cards without skills are "not reported" and left out of every count', () => {
    const u = skillUsage([makeCard({ sessionId: 'x' }), ...traces(2, () => ({ skills: skills([['deploy', 'project', 100]]) }))])
    assert.strictEqual(u.reportingTraces, 2)
    assert.strictEqual(u.rows.length, 1)
    assert.strictEqual(u.rows[0].tracesListed, 2)
    assert.strictEqual(u.rows[0].requestsListed, 8)
    // 100 description tokens × 4 requests, over 40,000 input, per trace.
    assert.strictEqual(u.descriptionShare, 0.01)
    assert.strictEqual(skillUsage([makeCard({ sessionId: 'x' })]).reportingTraces, 0)
  })

  test('loads: counted per trace and in all; tokens per load averages only known sizes', () => {
    const u = skillUsage(traces(3, i => ({
      skills: skills([['deploy', 'project', 50], ['docs', 'plugin', 80]], i === 0 ? [['deploy', 400], ['deploy', null]] : i === 1 ? [['deploy', 600]] : []),
    })))
    const deploy = u.rows.find(r => r.name === 'deploy')!
    assert.strictEqual(deploy.loads, 3)
    assert.strictEqual(deploy.tracesLoaded, 2)
    assert.strictEqual(deploy.tokensPerLoad, 500)
    assert.strictEqual(u.rows.find(r => r.name === 'docs')!.tokensPerLoad, null)
    // Most loaded first.
    assert.strictEqual(u.rows[0].name, 'deploy')
  })
})

suite('skills: never loaded in 30 days', () => {
  const listed = (i: number, extra: Partial<SessionSummaryCard> = {}) => ({
    skills: skills([['deploy', 'project', 200], ['mine', 'user', 100], ['vendor:docs', 'plugin', 300], ['loop', 'builtin', 300]], i === 0 ? [['deploy', 500]] : []),
    ...extra,
  })

  test('only the developer\'s own skills, listed in enough traces and loaded in none', () => {
    const u = unusedSkills(traces(UNUSED_SKILL_MIN_TRACES, i => listed(i)), NOW)!
    assert.deepStrictEqual(u.skills.map(s => s.name), ['mine'])
    // 100 tokens × 4 requests × 20 traces.
    assert.strictEqual(u.tokens, 8000)
    assert.strictEqual(u.sessionIds.length, UNUSED_SKILL_MIN_TRACES)
  })

  test('too few traces, or traces older than the window, are no evidence', () => {
    assert.strictEqual(unusedSkills(traces(UNUSED_SKILL_MIN_TRACES - 1, i => listed(i)), NOW), null)
    assert.strictEqual(unusedSkills(traces(UNUSED_SKILL_MIN_TRACES, i => listed(i, { startTime: day(31) })), NOW), null)
    assert.strictEqual(unusedSkills([makeCard({ sessionId: 'x', startTime: day(1) })], NOW), null)
  })

  test('becomes a ranked "how to spend less" action, prioritised by its share of input', () => {
    const actions = getCostSavingActions(traces(UNUSED_SKILL_MIN_TRACES, i => listed(i)), '', null, NOW)
    const a = actions.find(x => x.kind === 'unused_skills')!
    assert.strictEqual(a.title, '1 skill never loaded in 30 days')
    assert.match(a.evidence, /^mine\. Its description was sent with every request/)
    // 8,000 of 800,000 input tokens: 1%, medium.
    assert.strictEqual(a.priority, 'medium')
    assert.strictEqual(a.affectedSessions, UNUSED_SKILL_MIN_TRACES)
  })
})
