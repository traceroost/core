import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFileSync } from 'child_process'
import { buildPayloadForCard, createPayloadBuildCache } from '../../../cloud/org/payloadPreview'
import { setCredentialStore, type CredentialStore } from '../../../cloud/org/credentials'
import type { OrgCredentials } from '../../../cloud/org/config'
import type { SessionSummaryCard } from '../../../summarizers/summarizerTypes'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00', GIT_COMMITTER_DATE: '2026-01-01T00:00:00' },
  })
}

// `label` seeds the root commit's content so two repos built with pinned dates (for determinism
// elsewhere in this suite) don't collide on an identical, content-addressed root commit SHA.
function makeRepo(dir: string, label: string): void {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'main'])
  git(dir, ['config', 'user.email', 't@example.com'])
  git(dir, ['config', 'user.name', 'T'])
  fs.writeFileSync(path.join(dir, 'README.md'), `root: ${label}\n`)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', `root: ${label}`])
}

function memoryStore(initial: OrgCredentials | null): CredentialStore {
  let cur = initial
  return { load: () => cur, save: (c) => { cur = c }, clear: () => { cur = null } }
}

function makeCard(id: string, workspace: string, overrides: Partial<SessionSummaryCard> = {}): SessionSummaryCard {
  return {
    sessionId: id, traceId: 'trace-' + id, source: 'copilot', dataSource: 'otel', workspace,
    userRequest: 'test', model: 'gpt-4o', turns: 1,
    inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreateTokens: 0,
    cacheHitRate: 0, durationMs: 1000, startTime: '2026-01-01T00:00:00.000Z',
    filesRead: [], filesSearched: [], filesChanged: [], filesWritten: [],
    toolCounts: {}, totalToolCalls: 0, totalLlmCalls: 1, errors: 0,
    outcome: 'text_response', timeline: [], backgroundSpans: [], loopSignals: [],
    ...overrides,
  }
}

const CREDS: OrgCredentials = {
  endpoint: 'https://traceroost.com',
  orgId: 'org-1', installId: 'install-1', orgName: 'Acme', memberId: 'm-1', role: 'developer',
  perDeveloperVisibility: false,
  accessToken: 'access-1', refreshToken: 'refresh-1',
  accessTokenExpiresAt: Date.now() + 3600_000, linkedAt: new Date().toISOString(),
}

suite('org/payloadPreview — createPayloadBuildCache', () => {
  let repoA: string
  let repoB: string

  setup(() => {
    repoA = fs.mkdtempSync(path.join(os.tmpdir(), 'al-payloadcache-a-'))
    repoB = fs.mkdtempSync(path.join(os.tmpdir(), 'al-payloadcache-b-'))
    makeRepo(repoA, 'repo-a')
    makeRepo(repoB, 'repo-b')
    setCredentialStore(memoryStore(CREDS))
  })

  teardown(() => {
    setCredentialStore(undefined)
    fs.rmSync(repoA, { recursive: true, force: true })
    fs.rmSync(repoB, { recursive: true, force: true })
  })

  // Each of these promises runs `git` with its cwd inside a temp repo; let them settle before
  // teardown deletes it (Windows refuses to remove a directory a live process has as its cwd).
  test('repoKey() memoizes per (workspace, orgId) — a second card in the same repo reuses the same promise', async () => {
    const cache = createPayloadBuildCache()
    const p1 = cache.repoKey(repoA, 'org-1')
    const p2 = cache.repoKey(repoA, 'org-1')
    assert.strictEqual(p1, p2)

    const differentRepo = cache.repoKey(repoB, 'org-1')
    assert.notStrictEqual(differentRepo, p1)

    const differentOrg = cache.repoKey(repoA, 'org-2')
    assert.notStrictEqual(differentOrg, p1)
    await Promise.all([p1, differentRepo, differentOrg])
  })

  test('branch() memoizes per root', async () => {
    const cache = createPayloadBuildCache()
    const p1 = cache.branch(repoA)
    const p2 = cache.branch(repoA)
    assert.strictEqual(p1, p2)
    const other = cache.branch(repoB)
    assert.notStrictEqual(other, p1)
    await Promise.all([p1, other])
  })

  test('buildPayloadForCard produces the same payload shape with and without a cache', async () => {
    const cardA = makeCard('sA', repoA)
    const cardB = makeCard('sB', repoA)
    const cache = createPayloadBuildCache()

    const uncachedA = await buildPayloadForCard(cardA)
    const cachedA = await buildPayloadForCard(cardA, cache)
    const cachedB = await buildPayloadForCard(cardB, cache)

    assert.strictEqual(uncachedA.payload.repo_key_fp, cachedA.payload.repo_key_fp)
    assert.strictEqual(cachedA.payload.repo_key_fp, cachedB.payload.repo_key_fp, 'two sessions in the same repo must resolve to the same repo key')
    assert.strictEqual(cachedA.ungroupedReason, undefined)
  })

  test('per-model call counts count the calls that carry tokens, at their own model or the trace\'s', async () => {
    const llm = (model: string | undefined, inputTokens?: number) => ({ type: 'llm' as const, spanId: `s${Math.random()}`, label: 'x', durationMs: 0, isError: false, timestamp: '', ...(model ? { model } : {}), ...(inputTokens ? { inputTokens, outputTokens: 1 } : {}) })
    const card = makeCard('sModels', repoA, { model: 'gpt-4o', totalLlmCalls: 3, timeline: [llm('gpt-4o', 100), llm('gpt-4o-mini', 50), llm(undefined, 10), llm('gpt-4o')] })
    const { payload } = await buildPayloadForCard(card)
    const models = (payload as unknown as { session: { models?: Array<{ model: string; calls: number }> } }).session.models
    assert.deepStrictEqual(models, [{ model: 'gpt-4o', calls: 2 }, { model: 'gpt-4o-mini', calls: 1 }])
  })

  test('two sessions across two different repos still resolve to their own distinct repo keys under one shared cache', async () => {
    const cache = createPayloadBuildCache()
    const resultA = await buildPayloadForCard(makeCard('sA2', repoA), cache)
    const resultB = await buildPayloadForCard(makeCard('sB2', repoB), cache)
    assert.notStrictEqual(resultA.payload.repo_key_fp, resultB.payload.repo_key_fp)
  })

  test('a session still within the active-session grace window reports "in-progress" rather than classifying its (necessarily uncommitted-so-far) files as abandoned', async () => {
    const changed = path.join(repoA, 'README.md')
    fs.writeFileSync(changed, 'not yet committed\n')
    const card = makeCard('sGrace', repoA, {
      startTime: new Date().toISOString(),
      durationMs: 0,
      filesChanged: [changed],
    })
    const result = await buildPayloadForCard(card)
    assert.strictEqual(result.payload.session?.outcome, 'in-progress')
  })

  test('once the grace window has passed, the same uncommitted file classifies for real', async () => {
    const changed = path.join(repoA, 'README.md')
    fs.writeFileSync(changed, 'not yet committed\n')
    // Fixed, long-past startTime (same convention as makeCard's own default) rather than a
    // relative one — this suite's system clock only needs to be *after* it, not close to it.
    const card = makeCard('sPastGrace', repoA, {
      startTime: '2026-01-01T00:00:00.000Z',
      durationMs: 1000,
      filesChanged: [changed],
    })
    const result = await buildPayloadForCard(card)
    assert.strictEqual(result.payload.session?.outcome, 'abandoned')
  })
})

suite('org/payloadPreview — repo_name follows the member\'s consent', () => {
  let repo: string

  setup(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'al-payloadname-'))
    makeRepo(repo, 'repo-name')
    git(repo, ['remote', 'add', 'origin', 'git@github.com:acme/billing-service.git'])
  })

  teardown(() => {
    setCredentialStore(undefined)
    fs.rmSync(repo, { recursive: true, force: true })
  })

  test('granted: owner/repo from the origin remote, beside the repo hash, never the host', async () => {
    setCredentialStore(memoryStore({ ...CREDS, repoNamesConsent: 'granted', acceptsSessionFields: ['repo_name.owner'] }))
    const { payload } = await buildPayloadForCard(makeCard('sName1', repo))
    assert.strictEqual(payload.session?.repo_name, 'acme/billing-service')
    assert.ok(payload.session?.repo_hash)
    assert.ok(!JSON.stringify(payload).includes('github'))
  })

  test('granted, to a cloud without the owner form: the bare repo, no owner', async () => {
    setCredentialStore(memoryStore({ ...CREDS, repoNamesConsent: 'granted' }))
    const { payload } = await buildPayloadForCard(makeCard('sName1b', repo))
    assert.strictEqual(payload.session?.repo_name, 'billing-service')
    assert.ok(!JSON.stringify(payload).includes('acme'))
  })

  test('declined, unasked, a cloud without the setting, or an org with names off: no repo_name at all', async () => {
    const cases = [
      { repoNamesConsent: 'declined' as const },
      { repoNamesConsent: 'unasked' as const },
      { repoNamesConsent: undefined },
      { repoNamesConsent: 'granted' as const, repoNamesAllowed: false },
    ]
    for (const { repoNamesConsent, ...rest } of cases) {
      setCredentialStore(memoryStore({ ...CREDS, repoNamesConsent, ...rest }))
      const { payload } = await buildPayloadForCard(makeCard(`sName-${repoNamesConsent}`, repo))
      assert.ok(!('repo_name' in (payload.session ?? {})), `sent a name for ${repoNamesConsent}`)
    }
  })

  test('unlinked: the preview shows the name a new link would send', async () => {
    setCredentialStore(memoryStore(null))
    const { payload } = await buildPayloadForCard(makeCard('sName2', repo))
    assert.strictEqual(payload.session?.repo_name, 'acme/billing-service')
  })

  test('no repo key: no name, even when granted', async () => {
    setCredentialStore(memoryStore({ ...CREDS, repoNamesConsent: 'granted' }))
    const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'al-payloadname-none-'))
    try {
      const { payload } = await buildPayloadForCard(makeCard('sName3', notRepo))
      assert.ok(!('repo_name' in (payload.session ?? {})))
    } finally {
      fs.rmSync(notRepo, { recursive: true, force: true })
    }
  })
})
