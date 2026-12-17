/**
 * `traceroost --explain-payload` / `--dry-run` (AL 03).
 *
 * Prints the exact JSON that would be transmitted for a real session — not a synthetic example.
 * Works on a free install with no org linked (the repo key is then derived under a placeholder
 * salt, so the hashes are representative but not the ones a real org would produce). A test
 * asserts this output is byte-identical to what the forwarding queue enqueues (AL 04).
 *
 * The repository key is never printed, including here and in any verbose mode.
 */

import { loadAllSessions } from '../local/sessionLoader'
import { readServiceConfig, ensureInstallId } from '../../src/serviceConfig'
import { loadCredentials } from '../../src/cloud/org/credentials'
import { currentHostId, setHostStore, PREVIEW_HOST_ID } from '../../src/cloud/org/hostIdentity'
import { buildPayloadForCard, createPayloadBuildCache } from '../../src/cloud/org/payloadPreview'
import { stableStringify } from '../../src/cloud/forward/preview'
import { ForwardQueue } from '../../src/cloud/forward/queue'
import { privacyListLines } from '../../src/cloud/org/privacy'
import { previewManifestChunk } from '../../src/cloud/forward/traceManifest'
import { traceKeysInWindow, localHorizonOf, countTracesInWindow } from '../../src/traceIdentity'
import type { SessionSummaryCard } from '../../src/summarizers/summarizerTypes'

export interface ExplainOptions {
  last?: boolean
  sessionId?: string
  since?: string
  all?: boolean
  /** `--dry-run`: same output, framed as "would send" for a live session. */
  dryRun?: boolean
}

function selectSessions(all: SessionSummaryCard[], opts: ExplainOptions): SessionSummaryCard[] {
  if (opts.sessionId) return all.filter(s => s.sessionId === opts.sessionId)
  if (opts.since) {
    const cut = Date.parse(opts.since)
    return Number.isNaN(cut) ? [] : all.filter(s => Date.parse(s.startTime) >= cut)
  }
  if (opts.all) return all
  return all.slice(0, 1) // --last (the default)
}

/** One line naming the per-session fields that are easiest to misread as content. */
export const SESSION_FIELD_NOTE =
  'language / language_secondary are fixed ids from a 14-value list (derived locally from file extensions); ' +
  'files_changed / lines_added / lines_removed are counts only: no paths, no file content, and not git stats; ' +
  'host_id is a random id generated once for this host\'s own store, never derived from the machine; ' +
  'repo_name appears only once you agreed to send repo names (traceroost org repo-names); ' +
  'skills is counts and keyed skill hashes only, never a skill\'s name or text; ' +
  'timing is milliseconds only: where duration_ms went (working, waiting on a permission prompt, idle; no wait_ms for a log-file trace, whose record has no prompts); ' +
  'capture_gaps is fixed codes with counts only: where the trace\'s own record is damaged or cut short.'

/**
 * The per-session part of the output: one block per session, built by `buildPayloadForCard` — the
 * very function the forwarder's enqueue paths call — so what this prints is what a forward sends,
 * field for field. (It used to rebuild the payload here with its own copy of the card mapping and
 * hash the repo's *current* HEAD as the branch, which the forwarder stopped doing: a session with
 * no branch recorded at capture time is sent without `branch_hash`, and this printed one anyway.)
 * A session whose workspace can't be keyed is still sent, without repo grouping — printed with a
 * note saying so, never with a hash made up from this process's own working directory.
 */
export async function explainSessionBlocks(cards: SessionSummaryCard[]): Promise<string[]> {
  const cache = createPayloadBuildCache()
  const blocks: string[] = []
  for (const card of cards) {
    const built = await buildPayloadForCard(card, cache)
    const note = built.ungroupedReason
      ? `# ${card.sessionId}: no repository grouping (${built.ungroupedReason}; sent without repo_hash / branch_hash, never as a fake hash)\n`
      : ''
    blocks.push(note + stableStringify(built.payload))
  }
  return blocks
}

export async function runExplainPayload(opts: ExplainOptions): Promise<number> {
  const creds = loadCredentials()
  const config = ensureInstallId(readServiceConfig())
  // The standalone server's own host id (its data dir, as server.ts resolves it); a placeholder
  // when unlinked, like the org salt — and then no host-id file is written.
  setHostStore(process.env.DATA_DIR ?? config.dataDir)
  const hostId = creds ? currentHostId() : PREVIEW_HOST_ID

  // `--all` dumps the forwarding queue when it has anything in it — the exact bytes pending
  // right now — falling back to a preview built from all local sessions when it is empty.
  if (opts.all) {
    const queued = new ForwardQueue().list()
    if (queued.length > 0) {
      console.log(`# --explain-payload --all: ${queued.length} trace(s) currently queued for the next send.`)
      for (const line of privacyListLines('# ')) console.log(line)
      console.log('')
      for (const item of queued) {
        console.log(`# queued ${new Date(item.enqueuedAt).toISOString()} · key ${item.key} · attempts ${item.attempts}`)
        console.log(stableStringify(item.payload))
        console.log('')
      }
      return 0
    }
    console.log('# The forwarding queue is empty. Showing a preview built from local sessions instead.\n')
  }

  const all = loadAllSessions()
  if (all.length === 0) {
    console.log('No sessions recorded yet. Run an agent session, then try again.')
    return 0
  }
  const selected = selectSessions(all, opts)
  if (selected.length === 0) {
    console.log('No session matched. Try --last, --all, --session <id>, or --since <date>.')
    return 1
  }

  console.log(opts.dryRun
    ? '# --dry-run: this is what a forward would send for this session. Nothing is queued.'
    : '# --explain-payload: the exact bytes a forward sends. Run a packet capture and compare.')
  if (!creds) console.log('# This machine is NOT linked. Nothing is being sent. Hashes below use a placeholder org salt.')
  console.log('#')
  for (const line of privacyListLines('# ')) console.log(line)
  console.log('# ' + SESSION_FIELD_NOTE)
  console.log('')

  for (const block of await explainSessionBlocks(selected)) {
    console.log(block)
    console.log('')
  }

  // The trace manifest (stable trace identity): what reconciliation sends besides rollups.
  const chunk = previewManifestChunk({
    localHorizonMs: () => localHorizonOf(all),
    listTraceKeys: (fromMs, toMs) => traceKeysInWindow(all, fromMs, toMs),
    countTraces: (fromMs, toMs) => countTracesInWindow(all, fromMs, toMs),
  }, hostId)
  if (chunk) {
    console.log('# Trace manifest (POST /api/ingest/manifest): the newest day\'s chunk as it would be sent now.')
    console.log('# One chunk per UTC day of the settled window: the trace keys this machine still holds (the same')
    console.log('# session_id values above), so the cloud can retire traces it holds from this server that no')
    console.log('# longer exist here. Only window bounds and opaque UUIDs, nothing else. host_id is a random id')
    console.log('# generated once for this server\'s data dir (the editor extension has its own), so a manifest')
    console.log('# never retires a trace only the other one saw.')
    console.log(creds ? '# Sent by the forwarding timer.' : '# Not sent: this machine is not linked.')
    console.log(stableStringify(chunk))
    console.log('')
  }
  return 0
}

/** Parses the `--explain-payload` / `--dry-run` flags off argv. */
export function parseExplainFlags(args: string[]): ExplainOptions | null {
  if (!args.includes('--explain-payload') && !args.includes('--dry-run')) return null
  const valueAfter = (flag: string): string | undefined => {
    const i = args.indexOf(flag)
    return i >= 0 ? args[i + 1] : undefined
  }
  return {
    dryRun: args.includes('--dry-run'),
    last: args.includes('--last'),
    all: args.includes('--all'),
    sessionId: valueAfter('--session'),
    since: valueAfter('--since'),
  }
}
