/**
 * OpenCode's vocabulary: the `opencode.db` tables and JSON paths openCodeDb.ts queries, in either
 * storage schema (v1: session/message/part; v2, OpenCode 2.0+: session_v2/session_message and,
 * from 2.3, session_part). The schema is checked first; then each message is named by its role
 * (v1) or type (v2), and each part by its type.
 */

import type { KnownRecords } from '../types'

const SESSION_COLUMNS = ['id', 'parent_id', 'title', 'directory', 'model', 'time_created', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read', 'tokens_cache_write']

/** v1: table → the columns the reader selects or filters on. */
export const OPENCODE_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  session: SESSION_COLUMNS,
  message: ['id', 'session_id', 'data'],
  part:    ['session_id', 'message_id', 'data', 'time_created'],
}

/** v2 (session_part is optional: before 2.3 a message's tools are inline in its data). */
export const OPENCODE_SCHEMA_V2: Readonly<Record<string, readonly string[]>> = {
  session_v2:      SESSION_COLUMNS,
  session_message: ['id', 'session_id', 'type', 'seq', 'time_created', 'data'],
}

/** A row as classification sees it: `{ table: 'message', role }` (v1), `{ table: 'message', type }`
 *  (v2) or `{ table: 'part', type }`. */
export const OPENCODE_RECORDS: KnownRecords = {
  nameOf: r => {
    if (r['table'] === 'message') {
      const kind = typeof r['role'] === 'string' ? r['role'] : r['type']  // v1 role, v2 type
      return typeof kind === 'string' ? `message:${kind}` : 'message'
    }
    if (r['table'] === 'part') return typeof r['type'] === 'string' ? `part:${r['type']}` : 'part'
    return null
  },
  consumed: {
    'message:user':       [],
    'message:assistant':  [],
    // v2 only: a compaction's own model call, and the marker that ends a turn.
    'message:compaction': [],
    'message:idle':       [],
    'part:text':          [],
    'part:tool':          [],
    'part:step-finish':   [],
  },
  ignored: [
    'part:reasoning', 'part:step-start', 'part:file', 'part:patch',
    'part:snapshot', 'part:agent', 'part:subtask', 'part:retry', 'part:compaction',
    // v2 message types that carry no model call.
    'message:system', 'message:synthetic', 'message:skill', 'message:shell',
    'message:agent-switched', 'message:model-switched', 'message:location-switched',
  ],
  structural: [],
}
