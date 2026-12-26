import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { handleInstructionMessage, knownWorkspace, loadInstructionState, saveInstructionState, type InstructionHost, type InstructionState } from './instructionActions'
import type { SessionSummaryCard } from '../src/summarizers/summarizerTypes'
import { createCloudStoragePredicate } from '../src/cloudStoragePaths'
import { configureProjectAccess, resetProjectAccessForTests } from '../src/projectAccess'

suite('standalone instruction actions', () => {
  let dir: string
  let ws: string
  let stateFile: string

  setup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-instr-'))
    ws = path.join(dir, 'repo')
    fs.mkdirSync(ws)
    stateFile = path.join(dir, 'data', 'instruction-suggestions.json')
  })
  teardown(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  /** A host whose recorded sessions ran in `workspaces` (just `ws` by default). */
  function host(workspaces: string[] = [ws]): InstructionHost {
    return {
      sessions: () => workspaces.map((w, i) => ({ sessionId: `s${i}`, workspace: w } as SessionSummaryCard)),
      load: () => loadInstructionState(stateFile),
      save: (s: InstructionState) => saveInstructionState(stateFile, s),
      now: () => Date.parse('2026-10-01T12:00:00Z'),
    }
  }

  const apply = (extra: Record<string, unknown> = {}) => ({
    type: 'applyInstructionSuggestion', id: 'hot_file:a', workspace: ws, targetFile: 'CLAUDE.md',
    appliedText: 'Always read a.ts first.', category: 'context', title: 'Add a.ts', suggestedText: 'Always read a.ts first.',
    ...extra,
  })

  test('apply appends to the file, persists the record, and replies like the extension', () => {
    const r = handleInstructionMessage(apply(), host())
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.changed, ws)
    assert.deepStrictEqual(r.messages.map(m => m.type), ['appliedSuggestions', 'instructionApplied'])
    assert.strictEqual(r.messages[1].id, 'hot_file:a')
    const records = r.messages[0].records as Array<Record<string, unknown>>
    assert.strictEqual(records.length, 1)
    assert.strictEqual(records[0].appliedTo, 'CLAUDE.md')
    assert.strictEqual(records[0].appliedAt, '2026-10-01T12:00:00.000Z')
    assert.strictEqual(records[0].baselineInsufficient, true)
    assert.match(fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8'), /id:hot_file:a -->\nAlways read a\.ts first\./)

    const again = handleInstructionMessage({ type: 'getAppliedSuggestions', workspace: ws }, host())
    assert.strictEqual((again.messages[0].records as unknown[]).length, 1)
  })

  test('apply offers an undo; removing right after puts the file back exactly, or deletes a file Apply created', () => {
    const file = path.join(ws, 'CLAUDE.md')
    const r = handleInstructionMessage(apply(), host())
    assert.strictEqual(r.messages[1].undoUntil, Date.parse('2026-10-01T12:30:00Z'))
    handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: ws }, host())
    assert.ok(!fs.existsSync(file), 'Apply created the file, so undo removes it')

    fs.writeFileSync(file, '# Rules\nKeep it short.')
    handleInstructionMessage(apply(), host())
    handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: ws }, host())
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '# Rules\nKeep it short.')
  })

  test('once the file has changed since Apply, removing takes out only the block', () => {
    const file = path.join(ws, 'CLAUDE.md')
    fs.writeFileSync(file, '# Rules\n')
    handleInstructionMessage(apply(), host())
    fs.appendFileSync(file, '\nA line written after Apply.\n')
    handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: ws }, host())
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.includes('A line written after Apply.') && !text.includes('Always read a.ts first.'))
  })

  test('re-applying the same id replaces the record rather than duplicating it', () => {
    handleInstructionMessage(apply(), host())
    const r = handleInstructionMessage(apply({ appliedText: 'Edited.' }), host())
    const records = r.messages[0].records as Array<Record<string, unknown>>
    assert.strictEqual(records.length, 1)
    assert.strictEqual(records[0].appliedText, 'Edited.')
  })

  test('apply refuses a target outside the workspace and writes nothing', () => {
    for (const targetFile of ['../outside.md', path.join(dir, 'outside.md'), '.', '', 42, undefined]) {
      const r = handleInstructionMessage(apply({ targetFile }), host())
      assert.strictEqual(r.status, 400, String(targetFile))
      assert.match(r.error ?? '', /not an instruction file of this workspace/)
      assert.deepStrictEqual(r.messages, [])
    }
    assert.strictEqual(fs.existsSync(path.join(dir, 'outside.md')), false)
    assert.deepStrictEqual(loadInstructionState(stateFile).applied, [])
  })

  test('the workspace must be one the recorded sessions ran in', () => {
    const other = path.join(dir, 'other')
    fs.mkdirSync(other)
    for (const msg of [
      apply({ workspace: other }),
      { type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: other },
      { type: 'dismissInstructionSuggestion', id: 'hot_file:a', workspace: other },
      { type: 'getInstructionFiles', workspace: other },
    ]) {
      const r = handleInstructionMessage(msg, host([ws]))
      assert.strictEqual(r.status, 400, String(msg.type))
      assert.match(r.error ?? '', /not a workspace in the recorded sessions/)
    }
    assert.strictEqual(fs.existsSync(path.join(other, 'CLAUDE.md')), false)
    assert.strictEqual(fs.existsSync(stateFile), false)
  })

  test('knownWorkspace: exact, absolute session workspaces only', () => {
    const sessions = [{ workspace: ws }, { workspace: '' }, { workspace: 'relative/repo' }, {}] as SessionSummaryCard[]
    assert.strictEqual(knownWorkspace(ws, sessions), true)
    assert.strictEqual(knownWorkspace(path.join(ws, 'sub'), sessions), false)
    assert.strictEqual(knownWorkspace(path.dirname(ws), sessions), false)
    assert.strictEqual(knownWorkspace(ws + path.sep, sessions), false)
    assert.strictEqual(knownWorkspace('relative/repo', sessions), false)
    assert.strictEqual(knownWorkspace('', sessions), false)
  })

  test('each recorded workspace applies into its own folder, with its own records', () => {
    const other = path.join(dir, 'other')
    fs.mkdirSync(other)
    const h = host([ws, other])
    handleInstructionMessage(apply(), h)
    const r = handleInstructionMessage(apply({ workspace: other, targetFile: 'AGENTS.md', appliedText: 'Other.' }), h)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.changed, other)
    assert.strictEqual(r.messages[0].workspace, other)
    assert.ok(fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8').includes('Always read a.ts first.'))
    assert.ok(fs.readFileSync(path.join(other, 'AGENTS.md'), 'utf8').includes('Other.'))
    assert.strictEqual(fs.existsSync(path.join(other, 'CLAUDE.md')), false)

    // Same id in both repos: two records, and removing one leaves the other.
    assert.deepStrictEqual(loadInstructionState(stateFile).applied.map(a => [a.workspace, a.id]).sort(),
      [[ws, 'hot_file:a'], [other, 'hot_file:a']].sort())
    const removed = handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: other }, h)
    assert.deepStrictEqual(removed.messages, [{ type: 'appliedSuggestions', workspace: other, records: [] }])
    // Removed straight after Apply, which created the file: undo deletes it again.
    assert.strictEqual(fs.existsSync(path.join(other, 'AGENTS.md')), false)
    const left = handleInstructionMessage({ type: 'getAppliedSuggestions', workspace: ws }, h)
    assert.deepStrictEqual((left.messages[0].records as Array<{ id: string }>).map(a => a.id), ['hot_file:a'])

    // Dismissals are per workspace too.
    handleInstructionMessage({ type: 'dismissInstructionSuggestion', id: 'loop:x', workspace: other }, h)
    assert.deepStrictEqual(handleInstructionMessage({ type: 'getDismissedSuggestions', workspace: ws }, h).messages,
      [{ type: 'dismissedSuggestions', workspace: ws, ids: [] }])
    assert.deepStrictEqual(handleInstructionMessage({ type: 'getDismissedSuggestions', workspace: other }, h).messages,
      [{ type: 'dismissedSuggestions', workspace: other, ids: ['loop:x'] }])
  })

  test('apply refuses any file in the workspace that is not a detected instruction file', () => {
    fs.mkdirSync(path.join(ws, '.husky'))
    fs.writeFileSync(path.join(ws, '.husky', 'pre-commit'), '#!/bin/sh\n')
    const targets = [
      '.husky/pre-commit', '.git/hooks/pre-commit', 'package.json', 'README.md', 'src/CLAUDE.md',
      '.cursor/rules/other.mdc', path.join(ws, '.husky', 'pre-commit'), './CLAUDE.md',
      // .claude/CLAUDE.md is an instruction file only when it exists (detection then reports it).
      '.claude/CLAUDE.md',
    ]
    for (const targetFile of targets) {
      const r = handleInstructionMessage(apply({ targetFile }), host())
      assert.strictEqual(r.status, 400, targetFile)
      assert.match(r.error ?? '', /not an instruction file of this workspace/)
    }
    assert.strictEqual(fs.readFileSync(path.join(ws, '.husky', 'pre-commit'), 'utf8'), '#!/bin/sh\n')
    assert.strictEqual(fs.existsSync(path.join(ws, 'package.json')), false)
    assert.deepStrictEqual(loadInstructionState(stateFile).applied, [])
  })

  test('apply accepts every detected instruction file, including a Windows-style separator', () => {
    for (const targetFile of ['CLAUDE.md', 'AGENTS.md', '.github/copilot-instructions.md', '.cursor/rules/traceroost.mdc', '.github\\copilot-instructions.md']) {
      const r = handleInstructionMessage(apply({ targetFile, id: `x:${targetFile}` }), host())
      assert.strictEqual(r.status, 200, targetFile)
    }
    assert.ok(fs.existsSync(path.join(ws, '.github', 'copilot-instructions.md')))
    assert.ok(fs.existsSync(path.join(ws, '.cursor', 'rules', 'traceroost.mdc')))
    // The alternate location counts once it exists — detection reports it instead of CLAUDE.md.
    fs.rmSync(path.join(ws, 'CLAUDE.md'))
    fs.mkdirSync(path.join(ws, '.claude'))
    fs.writeFileSync(path.join(ws, '.claude', 'CLAUDE.md'), '# rules\n')
    assert.strictEqual(handleInstructionMessage(apply({ targetFile: '.claude/CLAUDE.md', id: 'alt' }), host()).status, 200)
    assert.match(fs.readFileSync(path.join(ws, '.claude', 'CLAUDE.md'), 'utf8'), /id:alt -->/)
  })

  test('a recorded workspace whose folder is gone lists no files and refuses apply/remove', () => {
    handleInstructionMessage(apply(), host())
    fs.rmSync(ws, { recursive: true, force: true })
    const files = handleInstructionMessage({ type: 'getInstructionFiles', workspace: ws }, host())
    assert.deepStrictEqual(files.messages, [{ type: 'instructionFiles', workspace: ws, files: [], missing: true }])
    const r = handleInstructionMessage(apply({ id: 'loop:y' }), host())
    assert.strictEqual(r.status, 409)
    assert.match(r.error ?? '', /no longer exists/)
    assert.strictEqual(fs.existsSync(ws), false, 'apply must not recreate the folder')
    const rm = handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: ws }, host())
    assert.strictEqual(rm.status, 409)
    assert.strictEqual(loadInstructionState(stateFile).applied.length, 1, 'the record is kept')
  })

  test('remove takes the block back out and replies with the remaining records', () => {
    fs.writeFileSync(path.join(ws, 'CLAUDE.md'), '# Rules\n')
    handleInstructionMessage(apply(), host())
    const r = handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'hot_file:a', workspace: ws }, host())
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(r.messages, [{ type: 'appliedSuggestions', workspace: ws, records: [] }])
    assert.strictEqual(fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8'), '# Rules\n')
    // Unknown id: nothing to do, nothing posted — same as the extension.
    const none = handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'nope', workspace: ws }, host())
    assert.deepStrictEqual(none, { status: 200, messages: [], changed: undefined })
  })

  test('remove refuses a stored appliedTo that escapes the workspace', () => {
    saveInstructionState(stateFile, { dismissed: [], applied: [{
      id: 'x', workspace: ws, category: 'context', title: '', suggestedText: '', appliedTo: '../../.bashrc',
      appliedText: 't', appliedAt: '2026-01-01T00:00:00.000Z', appliedAtMs: 0, baselineCostAvg: 0,
      baselineTurnsAvg: 0, baselineErrorRate: 0, baselineLoopRate: 0, baselineInsufficient: true,
    }] })
    const r = handleInstructionMessage({ type: 'removeInstructionSuggestion', id: 'x', workspace: ws }, host())
    assert.strictEqual(r.status, 400)
    assert.strictEqual(loadInstructionState(stateFile).applied.length, 1)
  })

  test('dismiss is recorded once per workspace and read back as ids', () => {
    for (let i = 0; i < 2; i++) {
      const r = handleInstructionMessage({ type: 'dismissInstructionSuggestion', id: 'loop:x', workspace: ws }, host())
      assert.deepStrictEqual(r.messages, [])
      assert.strictEqual(r.changed, ws)
    }
    assert.strictEqual(loadInstructionState(stateFile).dismissed.length, 1)
    const r = handleInstructionMessage({ type: 'getDismissedSuggestions', workspace: ws }, host())
    assert.deepStrictEqual(r.messages, [{ type: 'dismissedSuggestions', workspace: ws, ids: ['loop:x'] }])
    const other = handleInstructionMessage({ type: 'getDismissedSuggestions', workspace: '/elsewhere' }, host())
    assert.deepStrictEqual(other.messages, [{ type: 'dismissedSuggestions', workspace: '/elsewhere', ids: [] }])
  })

  test('getInstructionFiles answers with an instructionFiles message', () => {
    fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'hello')
    const r = handleInstructionMessage({ type: 'getInstructionFiles', workspace: ws }, host())
    assert.strictEqual(r.messages[0].type, 'instructionFiles')
    const files = r.messages[0].files as Array<{ path: string; exists: boolean; content: string }>
    assert.ok(files.some(f => f.exists && f.content === 'hello'))
  })

  test('missing fields and unknown types are 400s, not writes', () => {
    assert.strictEqual(handleInstructionMessage(null, host()).status, 400)
    assert.strictEqual(handleInstructionMessage({ type: 'dismissInstructionSuggestion', workspace: ws }, host()).status, 400)
    assert.strictEqual(handleInstructionMessage({ type: 'getAppliedSuggestions' }, host()).status, 400)
    assert.strictEqual(handleInstructionMessage({ type: 'getInstructionFiles' }, host()).status, 400)
    assert.strictEqual(handleInstructionMessage({ type: 'bogus', id: 'a', workspace: ws }, host()).status, 400)
    assert.strictEqual(handleInstructionMessage(apply({ appliedText: '' }), host()).status, 400)
    assert.strictEqual(fs.existsSync(stateFile), false)
  })

  test('a missing or corrupt state file loads as empty', () => {
    assert.deepStrictEqual(loadInstructionState(stateFile), { applied: [], dismissed: [] })
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    fs.writeFileSync(stateFile, '{not json')
    assert.deepStrictEqual(loadInstructionState(stateFile), { applied: [], dismissed: [] })
  })

  test('a corrupt state file is moved aside, and the next save is atomic and owner-only', () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    fs.writeFileSync(stateFile, '{"applied":[{"id":"x"')
    const logs: string[] = []
    loadInstructionState(stateFile, m => logs.push(m))
    assert.strictEqual(logs.length, 1)
    saveInstructionState(stateFile, { applied: [], dismissed: [] })
    const names = fs.readdirSync(path.dirname(stateFile)).sort()
    assert.strictEqual(names.length, 2, names.join(','))
    assert.ok(names.some(n => n.startsWith(`${path.basename(stateFile)}.corrupt-`)), names.join(','))
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(stateFile).mode & 0o777, 0o600)
  })

  // Uses the temp dir as a macOS home, so it needs POSIX paths — skipped on Windows (darwin-only guard).
  ;(process.platform === 'win32' ? test.skip : test)('a project in macOS cloud storage is listed as cloudStorage and never applied to, without being stat\'d', () => {
    // The temp dir stands in for the home directory; `repo` lives under its Library/CloudStorage.
    const cloudWs = path.join(dir, 'Library', 'CloudStorage', 'OneDrive-Acme', 'repo')
    const lstatCalls: string[] = []
    const predicate = createCloudStoragePredicate({
      platform: 'darwin', home: dir,
      fs: { lstatSync: p => { lstatCalls.push(p); return { isSymbolicLink: () => false } }, readlinkSync: () => { throw new Error('not a link') } },
    })
    configureProjectAccess({ host: 'standalone', predicate, home: dir, log: () => {} })
    try {
      const list = handleInstructionMessage({ type: 'getInstructionFiles', workspace: cloudWs }, host([cloudWs]))
      assert.deepStrictEqual(list.messages, [{ type: 'instructionFiles', workspace: cloudWs, files: [], cloudStorage: true }])
      const r = handleInstructionMessage(apply({ workspace: cloudWs }), host([cloudWs]))
      assert.strictEqual(r.status, 409)
      assert.match(r.error ?? '', /cloud storage/)
      assert.ok(!fs.existsSync(cloudWs), 'nothing created there')
      assert.deepStrictEqual(lstatCalls, [])
    } finally {
      resetProjectAccessForTests()
    }
  })
})
