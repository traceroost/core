import * as assert from 'assert'
import { mergeCacheSignals, normalizeLoopSignals, PATTERN_NAMES, SIGNAL_FORMULAS } from '../loopDetector'
import type { LoopSignal, LoopSignalType } from '../types'

function sig(type: LoopSignalType, extra: Partial<LoopSignal> = {}): LoopSignal {
  return {
    type, severity: 'warning', evidence: type, count: 2, examples: [`${type} example`],
    patternName: PATTERN_NAMES[type], action: type, ...extra,
  }
}

suite('Cache Waste — the three cache signals merged into one', () => {
  test('a list with no cache signal comes back unchanged', () => {
    const list = [sig('exact_tool_repeat'), sig('file_reread')]
    assert.strictEqual(mergeCacheSignals(list), list)
  })

  test('a lone mid-task re-save is left as it is', () => {
    const list = [sig('cache_miss', { wasteUsd: 0.5 })]
    assert.strictEqual(mergeCacheSignals(list), list)
  })

  test('all three causes become one Cache Waste signal that names each, in place of the first part', () => {
    const out = mergeCacheSignals([
      sig('exact_tool_repeat'),
      sig('cache_miss', { count: 4, wasteUsd: 0.25, trigger: 'four re-saves', steps: [{ index: 3, spanId: 'b', label: 'b', note: 'n', role: 'trigger' }] }),
      sig('file_reread'),
      sig('ttl_expiry', { count: 1, severity: 'critical', trigger: 'one long pause', steps: [{ index: 1, spanId: 'a', label: 'a', note: 'n', role: 'trigger' }] }),
      sig('low_cache_hit_ratio', { count: 12 }),
    ])
    assert.deepStrictEqual(out.map(s => s.type), ['exact_tool_repeat', 'cache_miss', 'file_reread'])
    const merged = out[1]
    assert.strictEqual(merged.patternName, 'Cache Waste')
    assert.strictEqual(merged.severity, 'critical')
    assert.strictEqual(merged.count, 4)
    assert.strictEqual(merged.wasteUsd, 0.25)
    assert.match(merged.evidence, /re-saved mid-task on 4 calls; 1 pause past the cache's lifetime; only 12% of the context reused \(~\$0\.250 extra\)/)
    assert.deepStrictEqual(merged.steps?.map(s => s.index), [1, 3])
    assert.strictEqual(merged.trigger, 'four re-saves one long pause')
  })

  test('a stored trace with only a pause signal reads as Cache Waste, and merging twice changes nothing', () => {
    const once = normalizeLoopSignals([sig('ttl_expiry', { count: 3 })])
    assert.strictEqual(once.length, 1)
    assert.strictEqual(once[0].type, 'cache_miss')
    assert.match(once[0].evidence, /3 pauses past the cache's lifetime/)
    assert.strictEqual(once[0].wasteUsd, undefined)
    assert.deepStrictEqual(normalizeLoopSignals(once), once)
  })

  test('the catalog lists Cache Waste and no longer lists the two folded types', () => {
    const keys = Object.keys(SIGNAL_FORMULAS)
    assert.ok(keys.includes('cache_miss'))
    assert.ok(!keys.includes('ttl_expiry'))
    assert.ok(!keys.includes('low_cache_hit_ratio'))
  })
})
