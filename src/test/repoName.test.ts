import * as assert from 'assert'
import { folderName, repoNameFromRemote, toWireRepoName } from '../repoName'

suite('repoName', () => {
  test('every remote form git accepts gives just the repo name: no owner, host or .git', () => {
    for (const url of [
      'git@github.com:acme/billing-service.git',
      'ssh://git@github.com/acme/billing-service.git',
      'https://github.com/acme/billing-service',
      'https://user:token@gitlab.example.com/group/sub/billing-service.git/',
      'git@bitbucket.org:billing-service.git',
      '/srv/git/billing-service.git',
      'C:\\repos\\billing-service',
    ]) {
      assert.strictEqual(repoNameFromRemote(url), 'billing-service', url)
    }
  })

  test('the wire form always matches the schema pattern', () => {
    assert.strictEqual(toWireRepoName('my repo (old)'), 'my-repo-old')
    assert.strictEqual(toWireRepoName('café'), 'caf')
    assert.strictEqual(toWireRepoName('x'.repeat(150))?.length, 100)
    for (const raw of ['', '.', '..', '---', '日本']) assert.strictEqual(toWireRepoName(raw), undefined, raw)
    for (const raw of ['web.app', 'a_b-c', 'Repo2']) assert.match(toWireRepoName(raw)!, /^[A-Za-z0-9._-]{1,100}$/)
  })

  test('no folder name for the home folder or the filesystem root, so a login name is never sent', () => {
    assert.strictEqual(folderName('/Users/jane', '/Users/jane'), undefined)
    assert.strictEqual(folderName('/Users/jane/', '/Users/jane'), undefined)
    assert.strictEqual(folderName('/', '/Users/jane'), undefined)
    assert.strictEqual(folderName('/Users/jane/code/web app', '/Users/jane'), 'web-app')
  })
})
