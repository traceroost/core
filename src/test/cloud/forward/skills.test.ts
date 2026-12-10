import * as assert from 'assert'
import * as crypto from 'crypto'
import { sessionRollupPayload, wireSkills, type SessionRollupInput } from '../../../cloud/forward/buildSessionRollup'
import { validateRollupPayload } from '../../../cloud/forward/validate'
import { wirePayload } from '../../../cloud/forward/sender'
import { skillHash, type RepoKeyContext } from '../../../repoKey'
import type { TraceSkills } from '../../../claudeSkills'

// `session.skills` (cloud plan 06, core plan 09 part 3): counts and keyed hashes only. Owner's
// decision 2026-12-09: a skill's name never reaches Cloud. Sent only to a cloud whose
// /api/roster/me lists `skills`.

const CTX: RepoKeyContext = { root: '/repo', key: crypto.createHash('sha256').update('skills-key').digest() }
const OTHER: RepoKeyContext = { root: '/repo', key: crypto.createHash('sha256').update('other-org').digest() }
const BASE: SessionRollupInput = {
  sessionId: '22222222-2222-4222-8222-222222222222', source: 'claude_code', model: 'claude-sonnet-5',
  startTime: '2026-12-01T10:00:00.000Z', durationMs: 1000, totalLlmCalls: 2,
  inputTokens: 10_000, outputTokens: 500, cacheReadTokens: 0, cacheCreateTokens: 0,
  errors: 0, toolCounts: {}, filesChanged: [], dataSource: 'log', sourceRank: 2,
}
const BUILD = { hostId: '0a0a0a0a-1111-4111-8111-aaaaaaaaaaaa' }
const SKILLS: TraceSkills = {
  available: [
    { name: 'deploy-prod', descriptionTokens: 40, scope: 'project' },
    { name: 'my-notes', descriptionTokens: 90, scope: 'user' },
    { name: 'acme:docs', descriptionTokens: 300, scope: 'plugin' },
    { name: 'loop', descriptionTokens: 200, scope: 'builtin' },
  ],
  descriptionTokens: 630,
  loads: [
    { name: 'deploy-prod', timestamp: 't1', tokens: 600, scope: 'project' },
    { name: 'deploy-prod', timestamp: 't2', tokens: null, scope: 'project' },
    { name: 'acme:docs', timestamp: 't3', tokens: null, scope: 'plugin' },
  ],
}

suite('cloud/forward: skills', () => {
  test('counts, and own and loaded skills as keyed hashes; valid against the rollup schema', () => {
    const p = sessionRollupPayload({ ...BASE, skills: SKILLS }, { ...BUILD, repoKey: CTX })
    const s = p.session!.skills!
    assert.deepStrictEqual({ listed: s.listed, description_tokens: s.description_tokens, load_count: s.load_count }, { listed: 4, description_tokens: 630, load_count: 3 })
    assert.deepStrictEqual(s.own, [
      { skill_hash: skillHash(CTX, 'deploy-prod'), scope: 'project', description_tokens: 40 },
      { skill_hash: skillHash(CTX, 'my-notes'), scope: 'user', description_tokens: 90 },
    ])
    assert.deepStrictEqual(s.loaded, [
      { skill_hash: skillHash(CTX, 'deploy-prod'), scope: 'project', loads: 2, tokens: 600 },
      { skill_hash: skillHash(CTX, 'acme:docs'), scope: 'plugin', loads: 1 },
    ])
    assert.deepStrictEqual(validateRollupPayload(p), [])
  })

  test('no skill name, description or path anywhere on the wire', () => {
    const json = JSON.stringify(sessionRollupPayload({ ...BASE, skills: SKILLS }, { ...BUILD, repoKey: CTX }))
    for (const name of ['deploy-prod', 'my-notes', 'acme', 'docs', 'loop']) assert.ok(!json.includes(name), name)
  })

  test('the hash is keyed per repo and org: the same skill elsewhere never matches', () => {
    assert.notStrictEqual(skillHash(CTX, 'deploy-prod'), skillHash(OTHER, 'deploy-prod'))
    assert.match(skillHash(CTX, 'deploy-prod'), /^[a-f0-9]{64}$/)
  })

  test('without a repo key only the counts go', () => {
    assert.deepStrictEqual(wireSkills(SKILLS, undefined), { listed: 4, description_tokens: 630, load_count: 3 })
  })

  test('not reported stays absent, never an empty "none"', () => {
    assert.ok(!('skills' in (sessionRollupPayload(BASE, { ...BUILD, repoKey: CTX }).session ?? {})))
  })

  test('a queued payload is sent without skills to a cloud that does not accept them', () => {
    const payload = sessionRollupPayload({ ...BASE, skills: SKILLS }, { ...BUILD, repoKey: CTX })
    assert.strictEqual(wirePayload(payload, { repoNamesConsent: 'granted' }).session?.skills, undefined)
    assert.deepStrictEqual(
      wirePayload(payload, { repoNamesConsent: 'granted', acceptsSessionFields: ['skills'] }).session?.skills,
      payload.session?.skills,
    )
  })
})
