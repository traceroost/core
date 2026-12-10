import * as assert from 'assert'
import * as os from 'os'
import { bareRepoName, folderName, repoNameFromRemote, toWireRepoName } from '../repoName'

const WIRE = /^(?=.{1,100}$)[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/
const HOME = '/Users/jane'

suite('repoName', () => {
  test('every hosted remote form gives owner/repo: never the host, scheme, login, port or .git', () => {
    for (const url of [
      'git@github.com:acme/billing-service.git',
      'ssh://git@github.com/acme/billing-service.git',
      'ssh://git@github.com:22/acme/billing-service.git',
      'git://github.com/acme/billing-service.git',
      'https://github.com/acme/billing-service',
      'https://user:token@github.com/acme/billing-service.git/',
      'github.com:acme/billing-service',
    ]) {
      assert.strictEqual(repoNameFromRemote(url, HOME), 'acme/billing-service', url)
    }
  })

  test('only the last two segments: a GitLab subgroup keeps its own group, not its parents', () => {
    assert.strictEqual(repoNameFromRemote('https://gitlab.example.com/acme/platform/billing-service.git', HOME), 'platform/billing-service')
    assert.strictEqual(repoNameFromRemote('git@gitlab.com:acme/platform/sub/api.git', HOME), 'sub/api')
  })

  test('Azure DevOps skips its _git segment, and ssh v3 remotes agree', () => {
    assert.strictEqual(repoNameFromRemote('https://dev.azure.com/acme/web/_git/api', HOME), 'web/api')
    assert.strictEqual(repoNameFromRemote('https://acme@dev.azure.com/acme/web/_git/api', HOME), 'web/api')
    assert.strictEqual(repoNameFromRemote('git@ssh.dev.azure.com:v3/acme/web/api', HOME), 'web/api')
  })

  test('a remote with one path segment gives just the name, never the host', () => {
    assert.strictEqual(repoNameFromRemote('git@bitbucket.org:billing-service.git', HOME), 'billing-service')
    assert.strictEqual(repoNameFromRemote('https://git.acme.io/billing-service', HOME), 'billing-service')
    assert.strictEqual(repoNameFromRemote('https://git.acme.io', HOME), undefined)
  })

  test('a path-on-disk remote reads like a folder: parent/name, parent left out where it is personal', () => {
    assert.strictEqual(repoNameFromRemote('/srv/git/billing-service.git', HOME), 'git/billing-service')
    assert.strictEqual(repoNameFromRemote('file:///srv/git/billing-service.git', HOME), 'git/billing-service')
    assert.strictEqual(repoNameFromRemote('C:\\repos\\billing-service', HOME), 'repos/billing-service')
    assert.strictEqual(repoNameFromRemote('C:\\billing-service', HOME), 'billing-service', 'a drive is not an owner')
    assert.strictEqual(repoNameFromRemote('/Users/jane/billing-service.git', HOME), 'billing-service', 'the home folder is not an owner')
  })

  test('the wire form always matches the schema pattern', () => {
    assert.strictEqual(toWireRepoName('my repo (old)'), 'my-repo-old')
    assert.strictEqual(toWireRepoName('café'), 'caf')
    assert.strictEqual(toWireRepoName('x'.repeat(150))?.length, 100)
    for (const raw of ['', '.', '..', '---', '日本']) assert.strictEqual(toWireRepoName(raw), undefined, raw)
    for (const raw of ['web.app', 'a_b-c', 'Repo2']) assert.match(toWireRepoName(raw)!, WIRE)
    assert.strictEqual(repoNameFromRemote('git@github.com:My Org/web app.git', HOME), 'My-Org/web-app')
    assert.strictEqual(repoNameFromRemote('git@github.com:../web.git', HOME), 'web', 'an unusable owner is dropped')
    const long = repoNameFromRemote(`git@github.com:${'o'.repeat(60)}/${'r'.repeat(60)}.git`, HOME)
    assert.strictEqual(long, 'r'.repeat(60), 'the owner is dropped when both do not fit in 100')
    for (const name of ['acme/billing-service', 'billing-service', long!]) assert.match(name, WIRE)
  })

  test('folders: parent/folder, without a parent that names the person, and nothing for home or root', () => {
    assert.strictEqual(folderName('/Users/jane', HOME), undefined)
    assert.strictEqual(folderName('/Users/jane/', HOME), undefined)
    assert.strictEqual(folderName('/', HOME), undefined)
    assert.strictEqual(folderName('/Users/jane/code/web app', HOME), 'code/web-app')
    assert.strictEqual(folderName('/Users/jane/web', HOME), 'web', 'a repo straight under home has no parent part')
    assert.strictEqual(folderName('/web', HOME), 'web', 'nor one straight under the root')
    const login = os.userInfo().username
    assert.strictEqual(folderName(`/home/${login}/web`, HOME), 'web', 'a parent named for the login is left out')
  })

  test('bareRepoName is what a cloud without the owner form gets', () => {
    assert.strictEqual(bareRepoName('acme/billing-service'), 'billing-service')
    assert.strictEqual(bareRepoName('billing-service'), 'billing-service')
  })
})
