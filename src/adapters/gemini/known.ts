/**
 * Gemini CLI's vocabulary: the `messages` of `~/.gemini/tmp/<hash>/chats/session-*.json` (or the
 * message lines of a `.jsonl` session)
 * (src/agentLogs/geminiCli.ts), each named by its `type`. Nothing in the file records the Gemini
 * CLI version. Best effort: from Gemini CLI's source, not a real capture.
 */
import type { KnownRecords } from '../types'

export const GEMINI_RECORDS: KnownRecords = {
  nameOf: r => (typeof r['type'] === 'string' ? r['type'] : null),
  consumed: {
    user:   ['content'],
    gemini: ['content'],
    error:  ['content'],
  },
  ignored: ['info', 'warning'],
  structural: ['tokens'],
}
