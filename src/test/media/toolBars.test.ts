import * as assert from 'assert'
import { TOOL_BARS, toolBars } from '../../../media/src/toolBars'

const tools = (n: number): Array<[string, number]> =>
  Array.from({ length: n }, (_, i) => [`tool${i}`, 100 - i] as [string, number])

suite('toolBars', () => {
  test('ranks most-used first, whatever the input order', () => {
    const bars = toolBars([['read', 3], ['edit', 9], ['bash', 5]])
    assert.deepStrictEqual(bars.map(b => b.name), ['edit', 'bash', 'read'])
    assert.ok(bars.every(b => !b.other))
  })

  test('past the top ten, the rest share one "Other" bar holding their total', () => {
    const bars = toolBars(tools(14))
    assert.strictEqual(bars.length, TOOL_BARS + 1)
    const other = bars[bars.length - 1]
    assert.strictEqual(other.other, true)
    assert.strictEqual(other.name, 'Other (4 tools)')
    assert.strictEqual(other.count, 90 + 89 + 88 + 87)
    assert.strictEqual(bars.reduce((t, b) => t + b.count, 0), tools(14).reduce((t, [, c]) => t + c, 0))
  })

  test('a single leftover tool keeps its own name rather than becoming "Other (1 tools)"', () => {
    const bars = toolBars(tools(TOOL_BARS + 1))
    assert.strictEqual(bars.length, TOOL_BARS + 1)
    assert.ok(bars.every(b => !b.other))
  })
})
