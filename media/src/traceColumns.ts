import type { SortKey } from './state'

/**
 * The Traces table's columns: which ones show, and in what order. Every column but Prompt can be
 * hidden, and every one can be moved; the choice is kept per device (localStorage, see state.ts)
 * and Reset puts back the default below. TraceRoost Cloud's Traces table uses the same model
 * (src/lib/trace-columns.ts there), with Trace ID in Prompt's place and Org member in Limit's.
 *
 * The default order follows the questions someone tuning their agents asks of a trace, left to
 * right: which trace it was (Agent, Started, Prompt), whether something went wrong (Signals), what
 * it cost (Est Cost, plan Limit, Tokens), how much work it took (Turns with errors, Duration),
 * whether the work landed (Outcome), and what to change (Model, Repo). Language and Changes start
 * hidden: they describe a trace rather than steer the next one, and every trace's Overview has them.
 */
export type TraceColumnId =
  | 'agent' | 'started' | 'prompt' | 'signals' | 'cost' | 'limit' | 'tokens' | 'turns'
  | 'duration' | 'outcome' | 'model' | 'repo' | 'language' | 'changes'

export interface TraceColumnDef<Id extends string = TraceColumnId> {
  id: Id
  /** The column's name in the Columns menu (the header may be shorter). */
  label: string
  /** Always shown: the column that says which trace a row is. It can still be moved. */
  locked?: boolean
  /** Hidden until turned on. */
  hiddenByDefault?: boolean
  /** A number column: right-aligned, with tabular figures, so digits line up down the column. */
  numeric?: boolean
  /** Shown only when there is something to put in it, whatever the menu says (named in the menu). */
  conditional?: string
}

export const TRACE_COLUMNS: ReadonlyArray<TraceColumnDef & { sortKey?: SortKey }> = [
  { id: 'agent',    label: 'Agent',     sortKey: 'source' },
  { id: 'started',  label: 'Started',   sortKey: 'start_time' },
  { id: 'prompt',   label: 'Prompt',    sortKey: 'prompt', locked: true },
  { id: 'signals',  label: 'Signals',   sortKey: 'signals' },
  { id: 'cost',     label: 'Est Cost',  sortKey: 'cost', numeric: true },
  { id: 'limit',    label: 'Plan limit', numeric: true, conditional: 'with plan limits on' },
  { id: 'tokens',   label: 'Tokens',    sortKey: 'total_tokens', numeric: true },
  { id: 'turns',    label: 'Turns',     sortKey: 'turns', numeric: true },
  { id: 'duration', label: 'Duration',  sortKey: 'duration_ms', numeric: true },
  { id: 'outcome',  label: 'Outcome',   sortKey: 'outcome', conditional: 'in a git repo' },
  { id: 'model',    label: 'Model',     sortKey: 'model' },
  { id: 'repo',     label: 'Repo',      sortKey: 'workspace', conditional: 'with more than one repo' },
  { id: 'language', label: 'Language',  sortKey: 'language', hiddenByDefault: true },
  { id: 'changes',  label: 'Changes',   sortKey: 'lines', hiddenByDefault: true },
]

/** Column order, and which columns are hidden. Ids are kept as plain arrays so a layout stores and
 *  compares as JSON. */
export interface ColumnLayout<Id extends string = TraceColumnId> {
  order: Id[]
  hidden: Id[]
}

export function defaultColumnLayout<Id extends string>(defs: ReadonlyArray<TraceColumnDef<Id>>): ColumnLayout<Id> {
  return { order: defs.map(d => d.id), hidden: defs.filter(d => d.hiddenByDefault && !d.locked).map(d => d.id) }
}

/**
 * A stored layout made safe for this version: unknown ids dropped, duplicates dropped, a locked
 * column never hidden, and a column this version added since (absent from the stored order) put
 * back next to the column it follows by default, with its default visibility.
 */
export function normalizeColumnLayout<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, stored: { order?: unknown; hidden?: unknown },
): ColumnLayout<Id> {
  const byId = new Map(defs.map(d => [d.id as string, d]))
  const order: Id[] = []
  for (const id of Array.isArray(stored.order) ? stored.order : []) {
    if (typeof id === 'string' && byId.has(id) && !order.includes(id as Id)) order.push(id as Id)
  }
  const known = new Set<string>(order)
  const hidden = new Set<Id>()
  for (const id of Array.isArray(stored.hidden) ? stored.hidden : []) {
    if (typeof id === 'string' && known.has(id) && !byId.get(id)!.locked) hidden.add(id as Id)
  }
  defs.forEach((d, i) => {
    if (known.has(d.id)) return
    // Insert after the nearest column that comes before it by default and is already placed.
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const k = order.indexOf(defs[j].id)
      if (k >= 0) { at = k + 1; break }
    }
    order.splice(at, 0, d.id)
    if (d.hiddenByDefault && !d.locked) hidden.add(d.id)
  })
  return { order, hidden: order.filter(id => hidden.has(id)) }
}

/** The stored JSON ({order, hidden}), or the default when there is none or it doesn't parse. */
export function parseColumnLayout<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, raw: string | null | undefined,
): ColumnLayout<Id> {
  if (!raw) return defaultColumnLayout(defs)
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return defaultColumnLayout(defs)
    return normalizeColumnLayout(defs, v as { order?: unknown; hidden?: unknown })
  } catch { return defaultColumnLayout(defs) }
}

export function serializeColumnLayout<Id extends string>(layout: ColumnLayout<Id>): string {
  return JSON.stringify({ order: layout.order, hidden: layout.hidden })
}

export function isDefaultColumnLayout<Id extends string>(defs: ReadonlyArray<TraceColumnDef<Id>>, layout: ColumnLayout<Id>): boolean {
  return serializeColumnLayout(layout) === serializeColumnLayout(defaultColumnLayout(defs))
}

/** The columns to draw, in order (before any column whose data is missing is left out). */
export function visibleColumns<Id extends string>(layout: ColumnLayout<Id>): Id[] {
  const hidden = new Set(layout.hidden)
  return layout.order.filter(id => !hidden.has(id))
}

export function setColumnVisible<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, layout: ColumnLayout<Id>, id: Id, visible: boolean,
): ColumnLayout<Id> {
  if (!layout.order.includes(id)) return layout
  if (!visible && defs.find(d => d.id === id)?.locked) return layout
  const hidden = new Set(layout.hidden)
  if (visible) hidden.delete(id); else hidden.add(id)
  return { order: layout.order, hidden: layout.order.filter(c => hidden.has(c)) }
}

/** Moves a column to `index` in the order (clamped to the ends), as a drag in the menu does. */
export function moveColumnTo<Id extends string>(layout: ColumnLayout<Id>, id: Id, index: number): ColumnLayout<Id> {
  const from = layout.order.indexOf(id)
  if (from < 0) return layout
  const order = layout.order.filter(c => c !== id)
  order.splice(Math.max(0, Math.min(order.length, index)), 0, id)
  return { order, hidden: order.filter(c => layout.hidden.includes(c)) }
}

/** Moves a column one place earlier (-1) or later (+1), as the menu's arrows do. */
export function moveColumn<Id extends string>(layout: ColumnLayout<Id>, id: Id, delta: -1 | 1): ColumnLayout<Id> {
  const from = layout.order.indexOf(id)
  if (from < 0) return layout
  return moveColumnTo(layout, id, from + delta)
}

/**
 * The Columns menu's on/off list from before columns could be moved (a JSON array of the optional
 * columns turned on, stored under 'traceroost-trace-columns'): the default layout with those
 * columns shown too, so nobody loses a column they had turned on.
 */
export function layoutFromLegacyShown(raw: string | null | undefined): ColumnLayout | null {
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return null
    let layout = defaultColumnLayout(TRACE_COLUMNS)
    for (const id of v) {
      if (typeof id === 'string' && TRACE_COLUMNS.some(c => c.id === id)) layout = setColumnVisible(TRACE_COLUMNS, layout, id as TraceColumnId, true)
    }
    return layout
  } catch { return null }
}
