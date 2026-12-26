import * as assert from 'assert'
import { mergeRepeatSignals, normalizeLoopSignals, PATTERN_NAMES, SIGNAL_FORMULAS } from '../loopDetector'
import type { LoopSignal, LoopSignalType } from '../types'

function sig(type: LoopSignalType, extra: Partial<LoopSignal> = {}): LoopSignal {
  return { type, severity: 'warning', evidence: `${type} evidence`, count: 5, examples: [type], patternName: PATTERN_NAMES[type], action: type, ...extra }
}

suite('Tool Call Deadlock — Multi-Step Oscillation folded in', () => {
  test('a list with no sequence signal comes back unchanged', () => {
    const list = [sig('exact_tool_repeat'), sig('file_reread')]
    assert.strictEqual(mergeRepeatSignals(list), list)
  })

  test('a sequence on its own becomes a Tool Call Deadlock that describes the sequence', () => {
    const out = mergeRepeatSignals([sig('file_reread'), sig('tool_call_cycle', { count: 6, severity: 'warning' })])
    assert.deepStrictEqual(out.map(s => s.type), ['file_reread', 'exact_tool_repeat'])
    assert.strictEqual(out[1].patternName, 'Tool Call Deadlock')
    assert.strictEqual(out[1].count, 6)
    assert.strictEqual(out[1].evidence, 'tool_call_cycle evidence')
  })

  test('both patterns become one signal with the worse severity and both evidences', () => {
    const out = mergeRepeatSignals([
      sig('exact_tool_repeat', { count: 34 }),
      sig('edit_revert_cycle'),
      sig('tool_call_cycle', { severity: 'critical' }),
    ])
    assert.deepStrictEqual(out.map(s => s.type), ['exact_tool_repeat', 'edit_revert_cycle'])
    assert.strictEqual(out[0].severity, 'critical')
    assert.strictEqual(out[0].count, 34)
    assert.strictEqual(out[0].evidence, 'exact_tool_repeat evidence; tool_call_cycle evidence')
  })

  test('normalizing a stored trace is idempotent and the catalog no longer lists the sequence type', () => {
    const once = normalizeLoopSignals([sig('tool_call_cycle')])
    assert.deepStrictEqual(normalizeLoopSignals(once), once)
    assert.ok(!Object.keys(SIGNAL_FORMULAS).includes('tool_call_cycle'))
  })
})
