import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { contentBeforeApply, recordApply, undoApply, undoUntil, clearUndoSnapshots, UNDO_WINDOW_MS } from '../instructionUndo'

suite('instructionUndo: exact undo of an Apply', () => {
  let dir: string
  let file: string
  const T0 = Date.parse('2026-12-01T10:00:00Z')
  setup(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-undo-')); file = path.join(dir, 'CLAUDE.md'); clearUndoSnapshots() })
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }))

  test('restores the earlier text when the file is as Apply left it', () => {
    fs.writeFileSync(file, 'before\r\n')
    const before = contentBeforeApply(file)
    fs.appendFileSync(file, '\n\nadded\n')
    assert.strictEqual(recordApply('ws', 'a', file, before, T0), T0 + UNDO_WINDOW_MS)
    assert.strictEqual(undoUntil('ws', 'a', T0 + 1000), T0 + UNDO_WINDOW_MS)
    assert.strictEqual(undoApply('ws', 'a', T0 + 1000), 'restored')
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'before\r\n')
    assert.strictEqual(undoApply('ws', 'a', T0 + 2000), 'none', 'a snapshot is used once')
  })

  test('deletes a file that Apply created', () => {
    const before = contentBeforeApply(file)
    assert.strictEqual(before, null)
    fs.writeFileSync(file, 'added\n')
    recordApply('ws', 'a', file, before, T0)
    assert.strictEqual(undoApply('ws', 'a', T0), 'restored')
    assert.ok(!fs.existsSync(file))
  })

  test('writes nothing once the file changed or the window ran out', () => {
    fs.writeFileSync(file, 'before\n')
    const before = contentBeforeApply(file)
    fs.appendFileSync(file, 'added\n')
    recordApply('ws', 'a', file, before, T0)
    fs.appendFileSync(file, 'edited later\n')
    assert.strictEqual(undoApply('ws', 'a', T0), 'changed')
    assert.ok(fs.readFileSync(file, 'utf8').includes('edited later'))

    recordApply('ws', 'b', file, 'x', T0)
    assert.strictEqual(undoApply('ws', 'b', T0 + UNDO_WINDOW_MS), 'none')
  })
})
