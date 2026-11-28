import * as assert from 'assert'
import { parseRepoNamesConsent } from '../../../cloud/org/oauthClient'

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
})
