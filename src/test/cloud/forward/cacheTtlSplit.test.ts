import * as assert from 'assert'
import { sessionRollupPayload, type SessionRollupInput } from '../../../cloud/forward/buildSessionRollup'
import { validateRollupPayload } from '../../../cloud/forward/validate'
import { wirePayload } from '../../../cloud/forward/sender'
import { acceptsSessionField } from '../../../cloud/org/config'
import { parseAcceptsSessionFields } from '../../../cloud/org/oauthClient'
import type { RollupPayload } from '../../../cloud/forward/schema'

// `session.tokens_cache_create_1h`: of the cache writes, the one-hour ones. Cloud's rollup schema
// refuses an unknown field, so it goes only to a cloud whose /api/roster/me lists it.

const BASE: SessionRollupInput = {
  sessionId: '11111111-1111-4111-8111-111111111111', source: 'claude_code', model: 'claude-sonnet-5',
  startTime: '2026-11-01T10:00:00.000Z', durationMs: 1000, totalLlmCalls: 2,
  inputTokens: 1_100_000, outputTokens: 500, cacheReadTokens: 900_000, cacheCreateTokens: 100_000,
  errors: 0, toolCounts: {}, filesChanged: [], dataSource: 'log', sourceRank: 2,
}
const BUILD = { hostId: '0a0a0a0a-1111-4111-8111-aaaaaaaaaaaa' }

suite('cloud/forward: the one-hour cache-write count', () => {
  test('sent as a count, clamped to the cache writes, and valid against the rollup schema', () => {
    const p = sessionRollupPayload({ ...BASE, cacheCreate1hTokens: 80_000 }, BUILD)
    assert.strictEqual(p.session?.tokens_cache_create_1h, 80_000)
    assert.deepStrictEqual(validateRollupPayload(p), [])
    const over = sessionRollupPayload({ ...BASE, cacheCreate1hTokens: 5_000_000 }, BUILD)
    assert.strictEqual(over.session?.tokens_cache_create_1h, 100_000)
  })

  test('absent when there is none to send', () => {
    for (const input of [BASE, { ...BASE, cacheCreate1hTokens: 0 }]) {
      assert.ok(!('tokens_cache_create_1h' in (sessionRollupPayload(input, BUILD).session ?? {})))
    }
  })

  test('the schema refuses anything but a count', () => {
    const p = sessionRollupPayload({ ...BASE, cacheCreate1hTokens: 80_000 }, BUILD)
    const bad = { ...p, session: { ...p.session, tokens_cache_create_1h: -1 } } as unknown as RollupPayload
    assert.ok(validateRollupPayload(bad).length > 0)
  })

  test('accepts_session_fields: field names only, bounded; an older cloud (no key) lists none', () => {
    assert.deepStrictEqual(parseAcceptsSessionFields({ accepts_session_fields: ['tokens_cache_create_1h'] }), ['tokens_cache_create_1h'])
    assert.deepStrictEqual(parseAcceptsSessionFields({ accepts_session_fields: ['ok_field', 'Bad Field', 7, 'x'.repeat(65)] }), ['ok_field'])
    assert.strictEqual(parseAcceptsSessionFields({}), undefined)
    assert.strictEqual(parseAcceptsSessionFields({ accepts_session_fields: 'tokens_cache_create_1h' }), undefined)
  })

  test('acceptsSessionField: only what the linked cloud lists; the unlinked preview shows it', () => {
    assert.strictEqual(acceptsSessionField({ acceptsSessionFields: ['tokens_cache_create_1h'] }, 'tokens_cache_create_1h'), true)
    assert.strictEqual(acceptsSessionField({}, 'tokens_cache_create_1h'), false)
    assert.strictEqual(acceptsSessionField({ acceptsSessionFields: [] }, 'tokens_cache_create_1h'), false)
    assert.strictEqual(acceptsSessionField(null, 'tokens_cache_create_1h'), true)
  })

  test('a queued payload is sent without the field to a cloud that does not accept it', () => {
    const payload = sessionRollupPayload({ ...BASE, cacheCreate1hTokens: 80_000 }, BUILD)
    const older = wirePayload(payload, { repoNamesConsent: 'granted' })
    assert.ok(!('tokens_cache_create_1h' in (older.session ?? {})))
    assert.strictEqual(older.session?.tokens_cache_create, 100_000)
    const current = wirePayload(payload, { repoNamesConsent: 'granted', acceptsSessionFields: ['tokens_cache_create_1h'] })
    assert.strictEqual(current, payload, 'nothing to strip: the queued payload goes as it is')
    assert.strictEqual(payload.session?.tokens_cache_create_1h, 80_000, 'the queued copy itself is not changed')
  })
})
