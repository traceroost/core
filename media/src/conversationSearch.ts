/**
 * The webview half of "Search whole conversations" (the host half is src/conversationSearch.ts).
 * While the box is ticked, each change to the Prompt filter asks the host, after a short pause, for
 * the traces whose conversation text matches; the answer lands in conversationMatches, which the
 * Prompt filter (state.ts matchesTextAndInitiator) reads.
 */
import { effect } from '@preact/signals'
import { conversationMatches, conversationSearchOn, sessionTextFilter, vscode, type ConversationMatchView } from './state'

/** Same floor as the host's (src/conversationSearch.ts CONVERSATION_SEARCH_MIN_CHARS). */
export const CONVERSATION_SEARCH_MIN_CHARS = 3
const DEBOUNCE_MS = 250

let timer: ReturnType<typeof setTimeout> | null = null
let started = false

/** The query as both sides match it, or null when there is nothing to ask. */
export function conversationQuery(text: string, on: boolean): string | null {
  const q = text.trim().toLowerCase()
  return on && q.length >= CONVERSATION_SEARCH_MIN_CHARS ? q : null
}

/** Starts the watcher once (App.tsx). */
export function startConversationSearch(): void {
  if (started) return
  started = true
  effect(() => {
    const q = conversationQuery(sessionTextFilter.value, conversationSearchOn.value)
    if (timer) { clearTimeout(timer); timer = null }
    if (q === null) return
    if (conversationMatches.peek()?.text === q) return
    timer = setTimeout(() => {
      timer = null
      vscode?.postMessage({ type: 'searchConversations', text: q })
    }, DEBOUNCE_MS)
  })
}

/** The host's `conversationMatches` reply. An answer for text no longer in the box is dropped. */
export function receiveConversationMatches(msg: { text?: unknown; matches?: unknown }): void {
  const text = typeof msg.text === 'string' ? msg.text.trim().toLowerCase() : ''
  if (text !== conversationQuery(sessionTextFilter.value, true)) return
  const bySession = new Map<string, ConversationMatchView>()
  for (const m of Array.isArray(msg.matches) ? msg.matches : []) {
    if (m && typeof m === 'object' && typeof (m as ConversationMatchView).sessionId === 'string') {
      const v = m as ConversationMatchView
      bySession.set(v.sessionId, { sessionId: v.sessionId, kind: String(v.kind ?? ''), snippet: String(v.snippet ?? '') })
    }
  }
  conversationMatches.value = { text, bySession }
}
