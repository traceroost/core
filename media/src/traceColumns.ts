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
  /** Takes the table's spare width, so it has no width of its own to drag. */
  fill?: boolean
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
  { id: 'prompt',   label: 'Prompt',    sortKey: 'prompt', locked: true, fill: true },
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

/** Column order, which columns are hidden, and the widths someone dragged (in pixels; a column
 *  with none keeps its default width). Plain arrays and an object, so a layout stores and compares
 *  as JSON. */
export interface ColumnLayout<Id extends string = TraceColumnId> {
  order: Id[]
  hidden: Id[]
  widths: Partial<Record<Id, number>>
}

/** A dragged column is never narrower or wider than these. */
export const MIN_COLUMN_WIDTH = 36
export const MAX_COLUMN_WIDTH = 800

export function clampColumnWidth(px: number): number {
  return Math.round(Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, px)))
}

export function defaultColumnLayout<Id extends string>(defs: ReadonlyArray<TraceColumnDef<Id>>): ColumnLayout<Id> {
  return { order: defs.map(d => d.id), hidden: defs.filter(d => d.hiddenByDefault && !d.locked).map(d => d.id), widths: {} }
}

/**
 * A stored layout made safe for this version: unknown ids dropped, duplicates dropped, a locked
 * column never hidden, and a column this version added since (absent from the stored order) put
 * back next to the column it follows by default, with its default visibility.
 */
export function normalizeColumnLayout<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, stored: { order?: unknown; hidden?: unknown; widths?: unknown },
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
  const widths: Partial<Record<Id, number>> = {}
  const storedWidths = stored.widths && typeof stored.widths === 'object' && !Array.isArray(stored.widths)
    ? stored.widths as Record<string, unknown> : {}
  for (const id of order) {
    const px = storedWidths[id]
    if (typeof px === 'number' && Number.isFinite(px) && !byId.get(id)!.fill) widths[id] = clampColumnWidth(px)
  }
  return { order, hidden: order.filter(id => hidden.has(id)), widths }
}

/** The stored JSON ({order, hidden}), or the default when there is none or it doesn't parse. */
export function parseColumnLayout<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, raw: string | null | undefined,
): ColumnLayout<Id> {
  if (!raw) return defaultColumnLayout(defs)
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return defaultColumnLayout(defs)
    return normalizeColumnLayout(defs, v as { order?: unknown; hidden?: unknown; widths?: unknown })
  } catch { return defaultColumnLayout(defs) }
}

export function serializeColumnLayout<Id extends string>(layout: ColumnLayout<Id>): string {
  // Widths in column order, so the same layout always serializes the same way.
  const widths: Record<string, number> = {}
  for (const id of layout.order) if (layout.widths[id] !== undefined) widths[id] = layout.widths[id]!
  return JSON.stringify({ order: layout.order, hidden: layout.hidden, widths })
}

export function isDefaultColumnLayout<Id extends string>(defs: ReadonlyArray<TraceColumnDef<Id>>, layout: ColumnLayout<Id>): boolean {
  return serializeColumnLayout(layout) === serializeColumnLayout(defaultColumnLayout(defs))
}

/**
 * The order columns give way in when the table is wider than its window: what describes a trace
 * goes first, what steers the next one last. Prompt (locked) never gives way.
 */
export const COLUMN_GIVE_WAY: readonly TraceColumnId[] = [
  'changes', 'language', 'repo', 'model', 'outcome', 'limit', 'duration', 'turns', 'tokens', 'started',
  'signals', 'cost', 'agent',
]

/**
 * The columns that fit `available` pixels: `columns` in order, less the first of `giveWay` (that
 * are showing) until the rest fit. A locked column never gives way. Nothing is saved: a column
 * left out here comes back as soon as the window is wide enough, and one hidden in the menu isn't
 * in `columns` to begin with.
 */
export function fitColumns<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, columns: readonly Id[], widthOf: (id: Id) => number,
  available: number, giveWay: readonly Id[],
): { shown: Id[]; squeezed: Id[] } {
  let total = columns.reduce((sum, id) => sum + widthOf(id), 0)
  const out = new Set<Id>()
  for (const id of giveWay) {
    if (total <= available) break
    if (!columns.includes(id) || defs.find(d => d.id === id)?.locked) continue
    out.add(id)
    total -= widthOf(id)
  }
  return { shown: columns.filter(id => !out.has(id)), squeezed: columns.filter(id => out.has(id)) }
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
  return { ...layout, hidden: layout.order.filter(c => hidden.has(c)) }
}

/** Sets a column's dragged width, or (null) puts its default width back. */
export function setColumnWidth<Id extends string>(
  defs: ReadonlyArray<TraceColumnDef<Id>>, layout: ColumnLayout<Id>, id: Id, px: number | null,
): ColumnLayout<Id> {
  if (!layout.order.includes(id) || defs.find(d => d.id === id)?.fill) return layout
  const widths = { ...layout.widths }
  if (px === null || !Number.isFinite(px)) delete widths[id]
  else widths[id] = clampColumnWidth(px)
  return { ...layout, widths }
}

/** Moves a column to `index` in the order (clamped to the ends), as a drag in the menu does. */
export function moveColumnTo<Id extends string>(layout: ColumnLayout<Id>, id: Id, index: number): ColumnLayout<Id> {
  const from = layout.order.indexOf(id)
  if (from < 0) return layout
  const order = layout.order.filter(c => c !== id)
  order.splice(Math.max(0, Math.min(order.length, index)), 0, id)
  return { ...layout, order, hidden: order.filter(c => layout.hidden.includes(c)) }
}

/** Moves a column to just before or after another, as dragging one header onto another does. */
export function moveColumnNextTo<Id extends string>(
  layout: ColumnLayout<Id>, id: Id, target: Id, side: 'before' | 'after',
): ColumnLayout<Id> {
  if (id === target || !layout.order.includes(id) || !layout.order.includes(target)) return layout
  const without = layout.order.filter(c => c !== id)
  return moveColumnTo(layout, id, without.indexOf(target) + (side === 'after' ? 1 : 0))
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
