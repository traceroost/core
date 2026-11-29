import * as assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import './domShim'
import { makeCard, makeSummary } from './fixtures'
import {
  activeTab, evidenceSessionIds, evidenceSessionLabel, filteredSessions, focusedSessionId, getSessionsPagination,
  openTrace, pageOfSession, sessionSortDir, sessionSortKey, sessionSummary, sessionsPage, sessionTextFilter,
  setSessionsPageSize, showTraces, timeRange,
} from '../../../media/src/state'

/**
 * Links into the Traces tab (state.ts → "Links into Traces"). A link to a trace that only works
 * when the trace is on page 1 shipped once (Analytics' Top 10): the link set the focus, and the
 * table never turned to the trace's page. Every link now goes through openTrace or showTraces, so
 * the Traces side is written once; this file checks the helpers and that no tab goes around them,
 * and tests/ux/traceLinks.spec.ts clicks each link with its trace past the first page.
 */

function mediaSrc(): string {
  for (const dir of [path.join(__dirname, '..', '..', '..', 'media', 'src'), path.join(process.cwd(), 'media', 'src')]) {
    if (fs.existsSync(path.join(dir, 'state.ts'))) return dir
  }
  throw new Error('media/src not found')
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** `file:line` for each line of a media/src file (state.ts aside) matching `re`. */
function linesMatching(re: RegExp): string[] {
  const root = mediaSrc()
  return sourceFiles(root)
    .filter(f => path.relative(root, f) !== 'state.ts')
    .flatMap(f => fs.readFileSync(f, 'utf-8').split('\n').flatMap((line, i) =>
      re.test(line) ? [`${path.relative(root, f).split(path.sep).join('/')}:${i + 1}`] : []))
}

const fileOf = (hit: string) => hit.replace(/:\d+$/, '')

suite('Links into Traces: nothing goes around openTrace / showTraces', () => {
  test('only state.ts switches to Traces for a trace (App.tsx opens it for Export, not a trace)', () => {
    const hits = linesMatching(/activeTab\.value\s*=\s*'sessions'/).filter(h => fileOf(h) !== 'App.tsx')
    assert.deepStrictEqual(hits, [], `Open a trace with openTrace(id), or a set with showTraces(ids, label) (state.ts), so the Traces tab turns to it; then add the link to tests/ux/traceLinks.spec.ts. Found: ${hits.join(', ')}`)
  })

  test('only the Traces table itself focuses a trace directly; elsewhere may only clear the focus', () => {
    const hits = linesMatching(/focusedSessionId\.value\s*=(?!=)\s*(?!\s|null\b)/).filter(h => fileOf(h) !== 'tabs/Sessions.tsx')
    assert.deepStrictEqual(hits, [], `Use openTrace(id) (state.ts). Found: ${hits.join(', ')}`)
  })

  test('only the Traces table itself sets the evidence view directly (its conversation bar)', () => {
    const hits = linesMatching(/evidenceSessionIds\.value\s*=(?!=)\s*(?!\s|null\b)/).filter(h => fileOf(h) !== 'tabs/Sessions.tsx')
    assert.deepStrictEqual(hits, [], `Use showTraces(ids, label) (state.ts). Found: ${hits.join(', ')}`)
  })
})

suite('Links into Traces: the helpers', () => {
  /** 100 traces in table order: s0 (newest) … s99, 20 to a page. */
  setup(() => {
    sessionSortKey.value = 'start_time'
    sessionSortDir.value = 'desc'
    timeRange.value = { preset: 'all' }
    sessionTextFilter.value = ''
    evidenceSessionIds.value = null
    focusedSessionId.value = null
    setSessionsPageSize(20)
    sessionSummary.value = makeSummary(Array.from({ length: 100 }, (_, i) => makeCard({ sessionId: `s${i}` })))
    activeTab.value = 'analytics'
  })
  teardown(() => {
    evidenceSessionIds.value = null
    focusedSessionId.value = null
    sessionSummary.value = makeSummary([])
    setSessionsPageSize('fit')
  })

  test('openTrace focuses the trace and shows Traces; the table knows which page to turn to', () => {
    openTrace('s87')
    assert.strictEqual(activeTab.value, 'sessions')
    assert.strictEqual(focusedSessionId.value, 's87')
    assert.strictEqual(pageOfSession('s87'), 4)
  })

  test('showTraces shows exactly those traces', () => {
    showTraces(['s2', 's95'], 'from a test')
    assert.strictEqual(activeTab.value, 'sessions')
    assert.strictEqual(evidenceSessionLabel.value, 'from a test')
    assert.deepStrictEqual(filteredSessions.value.map(s => s.sessionId).sort(), ['s2', 's95'])
  })

  test('showTraces starts on page 1, even with more traces than a page and the table deep in another list', () => {
    sessionsPage.value = 3
    showTraces(Array.from({ length: 70 }, (_, i) => `s${i}`), 'from a test')
    assert.strictEqual(getSessionsPagination(filteredSessions.value.length).page, 0)
  })
})
