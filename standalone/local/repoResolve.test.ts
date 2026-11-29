import * as assert from 'assert'
import { repoNotFoundLines } from './repoResolve'

const ID = '04f4510a2e2f1bdfb73c653d5e4204631e953bb04f0b90afdadec3490eb64f1f'

suite('repoResolve — not-found message', () => {
  test('a repo ID names the org and server it was checked against', () => {
    assert.deepStrictEqual(repoNotFoundLines(ID, { orgName: 'Acme', host: 'traceroost.com' }), [
      'Not a repository on this machine for Acme (traceroost.com). Nothing was requested from anywhere.',
      '(It may be on a different linked machine, or this ID is from another org.)',
    ])
  })

  test('unlinked: says a repo ID cannot match here', () => {
    const lines = repoNotFoundLines(ID, null)
    assert.strictEqual(lines[0], 'Not a repository on this machine. Nothing was requested from anywhere.')
    assert.match(lines[1], /isn't linked to TraceRoost Cloud/)
  })

  test('a repo name, or no scope known (the core edition), keeps the plain line', () => {
    const plain = ['Not a repository on this machine. Nothing was requested from anywhere.']
    assert.deepStrictEqual(repoNotFoundLines('billing-service', { orgName: 'Acme', host: 'traceroost.com' }), plain)
    assert.deepStrictEqual(repoNotFoundLines(ID, undefined), plain)
  })
})
