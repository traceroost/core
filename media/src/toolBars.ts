// The Tools chart's bars (tabs/Tools.tsx), kept apart from the component so it can be tested
// without the dashboard's state.

/** Tools drawn as their own bar; the rest share one "Other" bar (the table lists every tool). */
export const TOOL_BARS = 10

/** The bars to draw, most-used first: up to TOOL_BARS tools of their own, then one "Other" bar for
 *  the rest when there are more than one of them (a single leftover tool keeps its own name). */
export function toolBars(entries: Array<[string, number]>): Array<{ name: string; count: number; other: boolean }> {
  const sorted = [...entries].sort((a, b) => b[1] - a[1])
  if (sorted.length <= TOOL_BARS + 1) return sorted.map(([name, count]) => ({ name, count, other: false }))
  const rest = sorted.slice(TOOL_BARS)
  return [
    ...sorted.slice(0, TOOL_BARS).map(([name, count]) => ({ name, count, other: false })),
    { name: `Other (${rest.length} tools)`, count: rest.reduce((t, [, c]) => t + c, 0), other: true },
  ]
}
