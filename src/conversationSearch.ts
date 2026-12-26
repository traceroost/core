/**
 * Full-text search of past conversations: the prompt, the agent's replies and thinking, the tool
 * inputs it sent and the results it got back, and error messages. The dashboard's Prompt filter
 * matches the prompt and trace ids on its own; with "Search whole conversations" on, it also keeps
 * the traces this finds.
 *
 * Shared by both hosts: the extension searches its database's conversation_text table (written
 * beside timeline_entries, see database/writer.ts), the standalone server the cards it holds in
 * memory. Matching is a plain case-insensitive substring, the same as the Prompt filter.
 */

export const CONVERSATION_SEARCH_MIN_CHARS = 3
/** Traces returned for one search: enough for any page of results, small enough to post. */
export const CONVERSATION_SEARCH_MAX_TRACES = 500
/** Text kept per field per step. Long tool results are cut, so a match past this point is missed. */
export const CONVERSATION_TEXT_MAX_CHARS = 8000
const SNIPPET_CONTEXT = 60

export type ConversationTextKind = 'prompt' | 'reply' | 'thinking' | 'tool input' | 'tool result' | 'error'

export interface ConversationMatch {
  sessionId: string
  kind: ConversationTextKind
  /** About 120 characters around the first match, whitespace collapsed, with … where cut. */
  snippet: string
}

/** The parts of a timeline entry this searches, as stored. Field names match TimelineEntry. */
export interface SearchableEntry {
  responseText?: string
  thinking?: string
  toolInput?: string
  fullResult?: string
  resultSummary?: string
  errorMessage?: string
}

export interface SearchableCard {
  sessionId: string
  userRequest?: string
  timeline?: SearchableEntry[]
}

/** One step's searchable text, each field cut to CONVERSATION_TEXT_MAX_CHARS. */
export function entryTexts(entry: SearchableEntry): Array<[ConversationTextKind, string]> {
  const out: Array<[ConversationTextKind, string]> = []
  const add = (kind: ConversationTextKind, text: string | undefined) => {
    if (text && text.trim()) out.push([kind, text.length > CONVERSATION_TEXT_MAX_CHARS ? text.slice(0, CONVERSATION_TEXT_MAX_CHARS) : text])
  }
  add('reply', entry.responseText)
  add('thinking', entry.thinking)
  add('tool input', entry.toolInput)
  add('tool result', entry.fullResult || entry.resultSummary)
  add('error', entry.errorMessage)
  return out
}

/** The query as it is matched: trimmed and lower-cased, or null when too short to search. */
export function normalizeQuery(query: unknown): string | null {
  if (typeof query !== 'string') return null
  const q = query.trim().toLowerCase()
  return q.length >= CONVERSATION_SEARCH_MIN_CHARS && q.length <= 500 ? q : null
}

export function snippetAround(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET_CONTEXT)
  const end = Math.min(text.length, at + length + SNIPPET_CONTEXT)
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '…' : '') + body + (end < text.length ? '…' : '')
}

/** The first match in `texts`, in order, or null. `q` is already normalized. */
export function firstMatch(sessionId: string, texts: Iterable<[ConversationTextKind, string]>, q: string): ConversationMatch | null {
  for (const [kind, text] of texts) {
    const at = text.toLowerCase().indexOf(q)
    if (at >= 0) return { sessionId, kind, snippet: snippetAround(text, at, q.length) }
  }
  return null
}

/** Search cards held in memory (the standalone server). One match per trace, in card order. */
export function searchCards(cards: SearchableCard[], query: unknown, limit = CONVERSATION_SEARCH_MAX_TRACES): ConversationMatch[] {
  const q = normalizeQuery(query)
  if (q === null) return []
  const out: ConversationMatch[] = []
  for (const card of cards) {
    if (out.length >= limit) break
    function* texts(): Generator<[ConversationTextKind, string]> {
      if (card.userRequest) yield ['prompt', card.userRequest]
      for (const entry of card.timeline ?? []) yield* entryTexts(entry)
    }
    const m = firstMatch(card.sessionId, texts(), q)
    if (m) out.push(m)
  }
  return out
}
