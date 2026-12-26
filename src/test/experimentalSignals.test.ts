import * as assert from 'assert'
import { normalizeLoopSignals, setExperimentalSignals, experimentalSignalsOn, EXPERIMENTAL_SIGNAL_TYPES, PATTERN_NAMES } from '../loopDetector'
import type { LoopSignal, LoopSignalType } from '../types'

function sig(type: LoopSignalType): LoopSignal {
  return { type, severity: 'warning', evidence: type, count: 1, examples: [], patternName: PATTERN_NAMES[type], action: type }
}

suite('experimental signals — off by default', () => {
  const saved = process.env['TRACEROOST_EXPERIMENTAL_SIGNALS']
  teardown(() => {
    setExperimentalSignals(undefined)
    if (saved === undefined) { delete process.env['TRACEROOST_EXPERIMENTAL_SIGNALS'] } else { process.env['TRACEROOST_EXPERIMENTAL_SIGNALS'] = saved }
  })

  const list = () => [sig('exact_tool_repeat'), sig('chronic_tool_failures'), sig('context_flooding_risk'), sig('model_tier_mismatch'), sig('file_reread')]

  test('with nothing set, the three experimental signals are left out and the rest pass through', () => {
    delete process.env['TRACEROOST_EXPERIMENTAL_SIGNALS']
    assert.strictEqual(experimentalSignalsOn(), false)
    assert.deepStrictEqual(normalizeLoopSignals(list()).map(s => s.type), ['exact_tool_repeat', 'file_reread'])
  })

  test('TRACEROOST_EXPERIMENTAL_SIGNALS=1 keeps them', () => {
    process.env['TRACEROOST_EXPERIMENTAL_SIGNALS'] = '1'
    assert.strictEqual(normalizeLoopSignals(list()).length, 5)
  })

  test("the extension's setting wins over the environment variable, both ways", () => {
    process.env['TRACEROOST_EXPERIMENTAL_SIGNALS'] = '1'
    setExperimentalSignals(false)
    assert.strictEqual(normalizeLoopSignals(list()).length, 2)
    delete process.env['TRACEROOST_EXPERIMENTAL_SIGNALS']
    setExperimentalSignals(true)
    assert.strictEqual(normalizeLoopSignals(list()).length, 5)
  })

  test('the experimental set is exactly the three unconfirmed signals', () => {
    assert.deepStrictEqual([...EXPERIMENTAL_SIGNAL_TYPES].sort(), ['chronic_tool_failures', 'context_flooding_risk', 'model_tier_mismatch'])
  })
})
