/**
 * What a file-based reader in this folder hands LogReader for each trace (one per user turn):
 * enough for LogReader's `_buildCard` plus the trace key's parts. Kept free of LogReader state so
 * each format can be unit tested from a JSON fixture.
 */
import type { TimelineEntry } from '../summarizers/summarizerTypes'

export interface ParsedTurn {
  /** The turn's opening, for derivedTraceKey(agent, conversationId, opening). Stable across reads. */
  opening: string
  startMs: number
  endMs: number
  model: string
  models: string[]
  /** Non-cached input, cache reads, cache writes, output (thinking included). */
  input: number
  cacheRead: number
  cacheCreate: number
  output: number
  llmCalls: number
  peakContext: number
  userRequest: string
  toolCounts: Record<string, number>
  totalToolCalls: number
  filesRead: Set<string>
  filesChanged: Set<string>
  filesWritten: Set<string>
  filesSearched: Set<string>
  errors: number
  timeline: TimelineEntry[]
}

export function newTurn(opening: string, startMs: number, userRequest: string): ParsedTurn {
  return {
    opening, startMs, endMs: startMs, model: '', models: [],
    input: 0, cacheRead: 0, cacheCreate: 0, output: 0, llmCalls: 0, peakContext: 0,
    userRequest, toolCounts: {}, totalToolCalls: 0,
    filesRead: new Set(), filesChanged: new Set(), filesWritten: new Set(), filesSearched: new Set(),
    errors: 0, timeline: [],
  }
}

export function addModel(turn: ParsedTurn, model: string): void {
  if (!model) return
  turn.model = model
  if (!turn.models.includes(model)) turn.models.push(model)
}

export function countTool(turn: ParsedTurn, name: string): void {
  turn.totalToolCalls++
  turn.toolCounts[name] = (turn.toolCounts[name] ?? 0) + 1
}

export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
export const str = (v: unknown): string => (typeof v === 'string' ? v : '')
export function ms(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}
