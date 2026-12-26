import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { configuredMcpServers } from '../mcpConfig'

suite('mcpConfig: servers set up for a repo', () => {
  let root: string
  let home: string
  let repo: string
  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-mcp-'))
    home = path.join(root, 'home')
    repo = path.join(root, 'repo')
    fs.mkdirSync(home)
    fs.mkdirSync(repo)
  })
  teardown(() => fs.rmSync(root, { recursive: true, force: true }))

  test('no config files means no servers, and nothing throws', () => {
    assert.deepStrictEqual(configuredMcpServers(repo, home), [])
  })

  test('reads names from all three places, with local over project over user', () => {
    fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { command: 'x' }, shared: { url: 'https://a' } } }))
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: { github: { command: 'gh-mcp', env: { TOKEN: 'secret' } }, shared: {} },
      projects: { [path.resolve(repo)]: { mcpServers: { linear: {}, notes: {} } }, '/other': { mcpServers: { elsewhere: {} } } },
    }))
    assert.deepStrictEqual(configuredMcpServers(repo, home), [
      { name: 'linear', scope: 'local' },
      { name: 'notes', scope: 'local' },
      { name: 'shared', scope: 'project' },
      { name: 'github', scope: 'user' },
    ])
  })

  test('keeps names only, never a command, URL or environment', () => {
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', env: { TOKEN: 'secret' } } } }))
    const out = JSON.stringify(configuredMcpServers(repo, home))
    assert.ok(!out.includes('secret') && !out.includes('gh-mcp'))
  })

  test('a broken or odd-shaped file is skipped', () => {
    fs.writeFileSync(path.join(repo, '.mcp.json'), '{ not json')
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: ['a', 'b'], projects: 7 }))
    assert.deepStrictEqual(configuredMcpServers(repo, home), [])
  })
})
