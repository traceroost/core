import * as assert from 'assert'
import './domShim'
import {
  TRACE_COLUMNS, defaultColumnLayout, normalizeColumnLayout, parseColumnLayout, serializeColumnLayout,
  isDefaultColumnLayout, visibleColumns, setColumnVisible, setColumnWidth, moveColumn, moveColumnTo,
  moveColumnNextTo, layoutFromLegacyShown, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, COLUMN_GIVE_WAY, fitColumns, type TraceColumnDef,
} from '../../../media/src/traceColumns'
import {
  traceColumnLayout, shownTraceColumns, setTraceColumnShown, moveTraceColumn, resetTraceColumns, setTraceColumnWidth,
  sessionSortKey, sessionSortDir, sessionsPage,
} from '../../../media/src/state'

suite('Traces table columns', () => {
  test('the default puts what steers optimization first, and hides Language and Changes', () => {
    assert.deepStrictEqual(visibleColumns(defaultColumnLayout(TRACE_COLUMNS)), [
      'agent', 'started', 'prompt', 'signals', 'cost', 'limit', 'tokens', 'turns', 'duration', 'outcome', 'model', 'repo',
    ])
    assert.deepStrictEqual(defaultColumnLayout(TRACE_COLUMNS).hidden, ['language', 'changes'])
  })

  test('a narrow window leaves out what describes a trace first, never Prompt, and saves nothing', () => {
    const columns = visibleColumns(defaultColumnLayout(TRACE_COLUMNS))
    const w = (id: string) => (id === 'prompt' ? 240 : 80)
    const all = columns.length * 80 + 160
    assert.deepStrictEqual(fitColumns(TRACE_COLUMNS, columns, w, all, COLUMN_GIVE_WAY), { shown: columns, squeezed: [] })
    const narrower = fitColumns(TRACE_COLUMNS, columns, w, all - 100, COLUMN_GIVE_WAY)
    assert.deepStrictEqual(narrower.squeezed, ['model', 'repo'])
    assert.deepStrictEqual(narrower.shown, columns.filter(id => id !== 'repo' && id !== 'model'))
    const tiny = fitColumns(TRACE_COLUMNS, columns, w, 10, COLUMN_GIVE_WAY)
    assert.deepStrictEqual(tiny.shown, ['prompt'])
    // Only showing columns give way: a column hidden in the menu frees no room.
    const noRepo = columns.filter(id => id !== 'repo')
    assert.deepStrictEqual(fitColumns(TRACE_COLUMNS, noRepo, w, all - 100, COLUMN_GIVE_WAY).squeezed, ['model'])
    // Every column but Prompt can give way.
    assert.deepStrictEqual([...COLUMN_GIVE_WAY].sort(), TRACE_COLUMNS.filter(c => !c.locked).map(c => c.id).sort())
  })

  test('number columns are the ones marked numeric', () => {
    assert.deepStrictEqual(TRACE_COLUMNS.filter(c => c.numeric).map(c => c.id), ['cost', 'limit', 'tokens', 'turns', 'duration'])
  })

  test('hide and show a column; Prompt can never be hidden', () => {
    const base = defaultColumnLayout(TRACE_COLUMNS)
    const noModel = setColumnVisible(TRACE_COLUMNS, base, 'model', false)
    assert.ok(!visibleColumns(noModel).includes('model'))
    assert.ok(visibleColumns(setColumnVisible(TRACE_COLUMNS, noModel, 'model', true)).includes('model'))
    assert.strictEqual(setColumnVisible(TRACE_COLUMNS, base, 'prompt', false), base)
  })

  test('move a column by one place, clamped at the ends', () => {
    const base = defaultColumnLayout(TRACE_COLUMNS)
    assert.deepStrictEqual(moveColumn(base, 'cost', -1).order.slice(0, 5), ['agent', 'started', 'prompt', 'cost', 'signals'])
    assert.strictEqual(moveColumn(base, 'agent', -1).order[0], 'agent')
    assert.strictEqual(moveColumn(base, 'changes', 1).order.at(-1), 'changes')
  })

  test('drag a column to a position; it keeps its visibility', () => {
    const hiddenLang = defaultColumnLayout(TRACE_COLUMNS)
    const moved = moveColumnTo(hiddenLang, 'language', 0)
    assert.strictEqual(moved.order[0], 'language')
    assert.ok(moved.hidden.includes('language'))
    assert.strictEqual(moveColumnTo(hiddenLang, 'tokens', 99).order.at(-1), 'tokens')
  })

  test('drop a header before or after another', () => {
    const base = defaultColumnLayout(TRACE_COLUMNS)
    const before = moveColumnNextTo(base, 'model', 'signals', 'before').order
    assert.strictEqual(before.indexOf('model'), before.indexOf('signals') - 1)
    const after = moveColumnNextTo(base, 'agent', 'cost', 'after').order
    assert.strictEqual(after.indexOf('agent'), after.indexOf('cost') + 1)
    assert.strictEqual(moveColumnNextTo(base, 'cost', 'cost', 'after'), base)
  })

  test('a dragged width is kept within bounds, survives moves and hiding, and clears back to the default', () => {
    const base = defaultColumnLayout(TRACE_COLUMNS)
    assert.deepStrictEqual(base.widths, {})
    const wide = setColumnWidth(TRACE_COLUMNS, base, 'model', 180.6)
    assert.strictEqual(wide.widths.model, 181)
    assert.strictEqual(setColumnWidth(TRACE_COLUMNS, base, 'model', 5).widths.model, MIN_COLUMN_WIDTH)
    assert.strictEqual(setColumnWidth(TRACE_COLUMNS, base, 'model', 5000).widths.model, MAX_COLUMN_WIDTH)
    assert.strictEqual(moveColumn(wide, 'model', -1).widths.model, 181)
    assert.strictEqual(setColumnVisible(TRACE_COLUMNS, wide, 'model', false).widths.model, 181)
    assert.ok(!isDefaultColumnLayout(TRACE_COLUMNS, wide))
    assert.ok(isDefaultColumnLayout(TRACE_COLUMNS, setColumnWidth(TRACE_COLUMNS, wide, 'model', null)))
    // Prompt takes the spare width, so it has no width of its own.
    assert.strictEqual(setColumnWidth(TRACE_COLUMNS, base, 'prompt', 300), base)
  })

  test('a stored layout round-trips, and anything unknown or broken falls back safely', () => {
    const custom = setColumnWidth(TRACE_COLUMNS, moveColumn(setColumnVisible(TRACE_COLUMNS, defaultColumnLayout(TRACE_COLUMNS), 'repo', false), 'tokens', -1), 'cost', 90)
    assert.deepStrictEqual(parseColumnLayout(TRACE_COLUMNS, serializeColumnLayout(custom)), custom)
    assert.ok(isDefaultColumnLayout(TRACE_COLUMNS, parseColumnLayout(TRACE_COLUMNS, '{not json')))
    assert.ok(isDefaultColumnLayout(TRACE_COLUMNS, parseColumnLayout(TRACE_COLUMNS, '[]')))
    assert.ok(isDefaultColumnLayout(TRACE_COLUMNS, parseColumnLayout(TRACE_COLUMNS, null)))
    const odd = normalizeColumnLayout(TRACE_COLUMNS, {
      order: ['cost', 'cost', 'bogus', 7, 'agent'], hidden: ['prompt', 'bogus', 'cost'],
      widths: { cost: 'wide', agent: 2, prompt: 300, bogus: 50, tokens: Number.NaN },
    })
    // Stored columns keep their order; the missing ones slot in after their default neighbour.
    assert.deepStrictEqual(odd.order.slice(0, 2), ['cost', 'limit'])
    assert.strictEqual(odd.order.indexOf('started'), odd.order.indexOf('agent') + 1)
    assert.strictEqual(odd.order.length, TRACE_COLUMNS.length)
    assert.deepStrictEqual(odd.hidden.filter(id => id === 'prompt'), [])
    assert.ok(odd.hidden.includes('cost'))
    assert.deepStrictEqual(odd.widths, { agent: MIN_COLUMN_WIDTH })
  })

  test('a column added in a later version slots in next to its default neighbour', () => {
    const defs: TraceColumnDef<'a' | 'b' | 'c' | 'd'>[] = [
      { id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C', hiddenByDefault: true }, { id: 'd', label: 'D' },
    ]
    const stored = normalizeColumnLayout(defs, { order: ['d', 'b', 'a'], hidden: ['a'] })
    assert.deepStrictEqual(stored.order, ['d', 'b', 'c', 'a'])
    assert.deepStrictEqual(stored.hidden, ['c', 'a'])
  })

  test('the old on/off list keeps the columns it had turned on', () => {
    const layout = layoutFromLegacyShown(JSON.stringify(['language', 'changes', 'nonsense']))!
    assert.ok(visibleColumns(layout).includes('language'))
    assert.ok(visibleColumns(layout).includes('changes'))
    assert.strictEqual(layoutFromLegacyShown(null), null)
    assert.strictEqual(layoutFromLegacyShown('{'), null)
  })

  suite('state', () => {
    teardown(() => {
      resetTraceColumns()
      sessionSortKey.value = 'start_time'
      sessionSortDir.value = 'desc'
      sessionsPage.value = 0
    })

    test('hiding the column the table is sorted by goes back to newest first', () => {
      sessionSortKey.value = 'total_tokens'
      sessionSortDir.value = 'asc'
      sessionsPage.value = 3
      setTraceColumnShown('tokens', false)
      assert.ok(!shownTraceColumns.value.includes('tokens'))
      assert.strictEqual(sessionSortKey.value, 'start_time')
      assert.strictEqual(sessionSortDir.value, 'desc')
      assert.strictEqual(sessionsPage.value, 0)
    })

    test('moving or resizing a column keeps the sort; reset puts the default back', () => {
      sessionSortKey.value = 'cost'
      moveTraceColumn('cost', 1)
      setTraceColumnWidth('cost', 120)
      assert.strictEqual(traceColumnLayout.value.widths.cost, 120)
      assert.strictEqual(sessionSortKey.value, 'cost')
      assert.ok(!isDefaultColumnLayout(TRACE_COLUMNS, traceColumnLayout.value))
      resetTraceColumns()
      assert.ok(isDefaultColumnLayout(TRACE_COLUMNS, traceColumnLayout.value))
    })
  })
})
