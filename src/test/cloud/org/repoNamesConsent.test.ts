import * as assert from 'assert'
import { parseRepoNamesConsent } from '../../../cloud/org/oauthClient'
import { sendsRepoNames } from '../../../cloud/org/config'
import { wirePayload } from '../../../cloud/forward/sender'
import type { RollupPayload } from '../../../cloud/forward/schema'

suite('org/repoNamesConsent: /api/roster/me\'s repo_names_consent', () => {
  test('granted and declined pass through; null is a member never asked', () => {
    assert.strictEqual(parseRepoNamesConsent({ repo_names_consent: 'granted' }), 'granted')
    assert.strictEqual(parseRepoNamesConsent({ repo_names_consent: 'declined' }), 'declined')
    assert.strictEqual(parseRepoNamesConsent({ repo_names_consent: null }), 'unasked')
  })

  test('an older cloud (no key) or an unknown value is undefined, so no name is ever sent to it', () => {
    assert.strictEqual(parseRepoNamesConsent({}), undefined)
    assert.strictEqual(parseRepoNamesConsent({ repo_names_consent: 'yes' }), undefined)
  })

  test('names go only when the member granted them and the org allows them', () => {
    assert.strictEqual(sendsRepoNames({ repoNamesConsent: 'granted' }), true)
    assert.strictEqual(sendsRepoNames({ repoNamesConsent: 'granted', repoNamesAllowed: true }), true)
    assert.strictEqual(sendsRepoNames({ repoNamesConsent: 'granted', repoNamesAllowed: false }), false)
    for (const c of ['declined', 'unasked', undefined] as const) assert.strictEqual(sendsRepoNames({ repoNamesConsent: c }), false)
    assert.strictEqual(sendsRepoNames(null), true, 'the unlinked preview shows what a new link would send')
  })

  test('a name queued before names were turned off is left off on the wire', () => {
    const payload = { schema_version: '1', session: { session_id: 's', repo_hash: 'a'.repeat(64), repo_name: 'billing-service' } } as unknown as RollupPayload
    assert.strictEqual(wirePayload(payload, { repoNamesConsent: 'granted' }).session?.repo_name, 'billing-service')
    for (const creds of [{ repoNamesConsent: 'declined' as const }, { repoNamesConsent: 'granted' as const, repoNamesAllowed: false }]) {
      const out = wirePayload(payload, creds)
      assert.ok(!('repo_name' in (out.session ?? {})))
      assert.strictEqual(out.session?.repo_hash, 'a'.repeat(64))
    }
    assert.strictEqual(payload.session?.repo_name, 'billing-service', 'the queued copy itself is not changed')
  })

  test('owner/repo goes as is to a cloud that takes the owner form, and bare to one that does not', () => {
    const payload = { schema_version: '1', session: { session_id: 's', repo_hash: 'a'.repeat(64), repo_name: 'acme/billing-service' } } as unknown as RollupPayload
    const takes = { repoNamesConsent: 'granted' as const, acceptsSessionFields: ['tokens_cache_create_1h', 'repo_name.owner'] }
    assert.strictEqual(wirePayload(payload, takes), payload, 'nothing to change, so the same object')
    const older = { repoNamesConsent: 'granted' as const, acceptsSessionFields: ['tokens_cache_create_1h'] }
    assert.strictEqual(wirePayload(payload, older).session?.repo_name, 'billing-service')
    assert.strictEqual(wirePayload(payload, { repoNamesConsent: 'granted' }).session?.repo_name, 'billing-service', 'a cloud with no list at all')
    assert.ok(!('repo_name' in (wirePayload(payload, { ...takes, repoNamesConsent: 'declined' }).session ?? {})), 'consent still comes first')
    assert.strictEqual(payload.session?.repo_name, 'acme/billing-service', 'the queued copy itself is not changed')
  })
})
