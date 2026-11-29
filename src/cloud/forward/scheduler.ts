/**
 * Drives `drainQueue` on a timer (AL 04).
 *
 * "Send on a timer, not on session close, even though the trigger is session close" — closing a
 * session is a moment the developer is watching, and a network call attached to it is one they
 * notice when it is slow.
 *
 * No timer runs on an unlinked install. `syncToLinkState()` starts the interval when a
 * credential appears and stops it when one is removed, so linking/leaving takes effect without
 * a restart and an install that is never linked never starts a forwarding thread.
 */

import { drainQueue, type DrainDeps } from './sender'
import { DEFAULT_MAX_ITEMS } from './queue'
import { loadCredentials } from '../org/credentials'
import { refreshOrgNameIfStale } from '../org/link'
import { TraceManifestSender } from './traceManifest'
import { logDebug } from '../../logLevel'
import type { TraceManifestSource } from '../../cloudBridge'

// The most batches a single drain run could ever need to fully empty a queue at the hard item
// cap, at the default per-batch limit (`drainQueue`'s own `batchLimit ?? 200`) — a sanity
// backstop against an unbounded loop, not a limit expected to bite in practice.
const MAX_DRAIN_ITERATIONS_PER_RUN = Math.ceil(DEFAULT_MAX_ITEMS / 200)
// How long `drainWhenIdle` lets items gather before draining: long enough to batch a burst of
// enqueues into one request, short enough that the cloud sees the first traces within seconds.
const WHEN_IDLE_DELAY_MS = 1_000
/** After a refresh that failed for a reason other than a dead credential (a timeout, a 5xx, a lost
 *  response), the next try comes this soon — doubling per failure up to the regular interval —
 *  rather than on the next 5-minute tick: the cloud keeps the just-replaced refresh token usable
 *  only for a short grace window, and a laptop that sleeps through a tick can miss it. */
export const AUTH_RETRY_BASE_MS = 30_000

let catchUpsInFlight = 0

/** Marks a catch-up pass (org/reconcileUnsent.ts) as still adding to the queue, until the returned
 *  function is called. The trace manifest waits for it: mid-pass the queue can briefly be empty
 *  while sessions not yet queued are still unsent, and a manifest listing them would only come
 *  back gated. */
export function beginCatchUp(): () => void {
  catchUpsInFlight++
  let ended = false
  return () => { if (!ended) { ended = true; catchUpsInFlight-- } }
}

export interface ForwardScheduler {
  /** Re-evaluate whether the timer should be running (call after link / leave). */
  syncToLinkState(): void
  /** Drain soon, ignoring the interval (call after a session close enqueues something) — still
   *  respects each item's own backoff, same as the automatic timer, so this alone won't retry
   *  something that failed recently. */
  drainSoon(): void
  /** Drain shortly, for a caller that is still adding to the queue (the post-link catch-up queues
   *  the history one session at a time): safe to call on every item. Unlike `drainSoon` it never
   *  pushes a pending drain back, so the first items go out while the rest are still being
   *  prepared, and a call made mid-drain runs one more drain right after, so nothing queued during
   *  it waits for the next tick. */
  drainWhenIdle(): void
  /** Immediately attempts every queued item, ignoring backoff — for a deliberate, user-initiated
   *  "check for unsent traces" click, not automatic. See `DrainDeps.force`'s doc comment for why
   *  this needs to exist separately from `drainSoon`: fixing whatever was actually broken doesn't
   *  reset an item's own backoff clock, so without this a developer who just fixed and redeployed
   *  the actual problem has no way to confirm it themselves short of waiting out up to an hour of
   *  exponential backoff. Resolves once the drain (and any immediate follow-up batches) finishes,
   *  so a caller can push a fresh status right after. A no-op on an unlinked install. */
  checkNow(): Promise<void>
  /** True for the duration of an actual drain attempt (from just before `drainQueue` is called to
   *  just after it resolves) — the Org panel's state dot uses this to blink only while a trace is
   *  actually in transit, rather than whenever the linked state is otherwise healthy. */
  isDraining(): boolean
  dispose(): void
}

export function startForwardScheduler(opts: {
  intervalMs?: number
  notify?: DrainDeps['notify']
  log?: (msg: string) => void
  /** Called after every real drain attempt (sent something, failed, or nothing was eligible) —
   *  never after a tick skipped outright (already draining, or no credential) — and also, mid-drain,
   *  right after each individual item leaves the queue (see `drainQueue`'s `onItemDone`), so a
   *  large backlog's count visibly ticks down as it sends instead of sitting frozen at its
   *  pre-drain total for however long the whole batch takes. The queue depth and connectivity
   *  indicator shown in the Org panel only change as a result of these, so this is the one place
   *  a host needs to hook to keep that panel live instead of stale until the next time it's
   *  reopened. */
  onDrainComplete?: () => void
  /** Called right as a drain attempt starts (before the first `drainQueue` call), so a host can
   *  push a status update that shows the state dot blinking while traces are actually in transit.
   *  Never called for a tick skipped outright (already draining, or no credential) — same as
   *  `onDrainComplete`. */
  onDrainStart?: () => void
  /** Forwarded to every `drainQueue` call's `DrainDeps.recordSent` — see there. */
  recordSent?: DrainDeps['recordSent']
  /** Run before each drain: re-reads the member's repo-names answer and the org's switch (at most
   *  every 15 minutes, link.ts) so a change made on the web takes effect. Defaults to
   *  `refreshOrgNameIfStale` on a real install; a test with its own `baseHome` gets none unless it
   *  passes one, so its fake cloud sees only the requests it counts. */
  rosterRecheck?: () => Promise<unknown>
  /** Test-only — every other piece of `cloud/forward` already threads this through instead of
   *  always touching the real `~/.traceroost`; kept optional so no real caller needs to pass it. */
  baseHome?: string
  /** Test-only — lets a test exercise the multi-batch keep-draining loop below without needing a
   *  real backlog past `drainQueue`'s default 200-item `batchLimit`. No real caller needs to
   *  override this. */
  batchLimit?: number
  /** The host's local store, for the trace manifest (traceManifest.ts) — sent after each drain,
   *  once the queue is empty. Absent: no manifest. */
  traceManifest?: TraceManifestSource
  /** Test-only override for `AUTH_RETRY_BASE_MS`. */
  authRetryBaseMs?: number
} = {}): ForwardScheduler {
  const intervalMs = opts.intervalMs ?? 5 * 60_000
  let timer: ReturnType<typeof setInterval> | undefined
  let draining = false
  let soonTimer: ReturnType<typeof setTimeout> | undefined
  let authRetryTimer: ReturnType<typeof setTimeout> | undefined
  let authFailures = 0
  let drainAgain = false
  const rosterRecheck = opts.rosterRecheck ?? (opts.baseHome === undefined ? () => refreshOrgNameIfStale(opts.log) : undefined)
  const manifest = opts.traceManifest ? new TraceManifestSender(opts.traceManifest, { log: opts.log, baseHome: opts.baseHome }) : undefined

  const run = async (runOpts: { force?: boolean } = {}) => {
    if (draining) return
    if (!loadCredentials()) { stop(); return }
    draining = true
    opts.onDrainStart?.()
    try {
      // The member's repo-names answer and the org's switch can change on the web; re-read them
      // (at most every 15 minutes, link.ts) so this drain sends names only if they still may go.
      // sender.ts strips a queued name that may not. Best-effort: a failed read keeps the cache.
      await rosterRecheck?.().catch(() => undefined)
      let res = await drainQueue({ onBatchRequest: st => logDebug(opts.log, `[TraceRoost] Forwarding batch: ${st.items} items, ${st.rawBytes} B -> ${st.wireBytes} B on the wire, ${st.ms} ms, HTTP ${st.status}`), notify: opts.notify, baseHome: opts.baseHome, batchLimit: opts.batchLimit, onItemDone: opts.onDrainComplete, recordSent: opts.recordSent, force: runOpts.force })
      if (res.sent > 0 || res.droppedInvalid > 0) {
        logDebug(opts.log, `[TraceRoost] Forwarding: sent ${res.sent}, dropped ${res.droppedInvalid} invalid, ${res.remaining} queued`)
      }
      // A single drain caps itself at `batchLimit` (200) items so one tick never blocks the timer
      // — but left alone, a backlog bigger than that (right after "Check for unsent traces" on a
      // large history, say) would only shrink by 200 once every 5 minutes. Keep going immediately
      // while a batch is genuinely making progress with nothing stopping it (`stopped: null`
      // means the batch completed with no auth/rate-limit/offline condition hit); any other
      // `stopped` reason means retrying right now would just fail the same way, so defer to the
      // normal timer/backoff instead. Capped at `DEFAULT_MAX_ITEMS / batchLimit` iterations — the
      // most batches a single drain could ever need to empty a full queue — as a sanity backstop,
      // not a real limit expected to bite.
      let iterations = 1
      while (res.stopped === null && res.remaining > 0 && iterations < MAX_DRAIN_ITERATIONS_PER_RUN) {
        res = await drainQueue({ onBatchRequest: st => logDebug(opts.log, `[TraceRoost] Forwarding batch: ${st.items} items, ${st.rawBytes} B -> ${st.wireBytes} B on the wire, ${st.ms} ms, HTTP ${st.status}`), notify: opts.notify, baseHome: opts.baseHome, batchLimit: opts.batchLimit, onItemDone: opts.onDrainComplete, recordSent: opts.recordSent, force: runOpts.force })
        iterations++
        if (res.sent > 0 || res.droppedInvalid > 0) {
          logDebug(opts.log, `[TraceRoost] Forwarding: sent ${res.sent}, dropped ${res.droppedInvalid} invalid, ${res.remaining} queued`)
        }
      }
      if (res.remaining > 0 && iterations >= MAX_DRAIN_ITERATIONS_PER_RUN) {
        opts.log?.(`[TraceRoost] Forwarding: paused after ${iterations} batches this run with ${res.remaining} still queued; resuming on the next tick`)
      }
      if (res.stopped === 'membership-revoked') stop()
      // The credential is still here (a permanent refresh failure unlinks), so the refresh failed
      // transiently: try again soon, backing off, instead of waiting out the interval.
      if (res.stopped === 'auth-failed' && loadCredentials()) {
        authFailures++
        const delay = Math.min(intervalMs, (opts.authRetryBaseMs ?? AUTH_RETRY_BASE_MS) * 2 ** (authFailures - 1))
        if (authRetryTimer) clearTimeout(authRetryTimer)
        authRetryTimer = setTimeout(() => { authRetryTimer = undefined; void run() }, delay + Math.floor(Math.random() * delay * 0.2))
        authRetryTimer.unref?.()
      } else if (res.stopped !== 'auth-failed') {
        authFailures = 0
      }
    } catch (err) {
      opts.log?.(`[TraceRoost] Forwarding drain error: ${(err as Error).message}`)
    } finally {
      draining = false
      opts.onDrainComplete?.()
    }
    if (drainAgain) { drainAgain = false; scheduler.drainWhenIdle() }
    // After the drain, not inside it: the manifest only goes out once the queue holds no session
    // rollups (see traceManifest.ts), and it isn't "a trace in transit" for the Org panel's dot.
    // Not awaited, so checkNow() still resolves when the drain does; it guards its own overlap.
    // Held while a catch-up is still queueing (`beginCatchUp`): the drain after it runs it.
    if (manifest && loadCredentials() && catchUpsInFlight === 0) void manifest.run()
  }

  const start = () => {
    if (timer) return
    timer = setInterval(() => { void run() }, intervalMs)
    timer.unref?.()
    void run()
  }

  const stop = () => {
    if (timer) { clearInterval(timer); timer = undefined }
    if (authRetryTimer) { clearTimeout(authRetryTimer); authRetryTimer = undefined }
  }

  // Initial evaluation.
  if (loadCredentials()) start()

  const scheduler: ForwardScheduler = {
    syncToLinkState() {
      if (loadCredentials()) start()
      else stop()
    },
    drainSoon() {
      if (!loadCredentials()) return
      if (soonTimer) clearTimeout(soonTimer)
      soonTimer = setTimeout(() => { soonTimer = undefined; void run() }, 3_000)
      soonTimer.unref?.()
    },
    drainWhenIdle() {
      if (!loadCredentials()) return
      if (draining) { drainAgain = true; return }
      if (soonTimer) return
      soonTimer = setTimeout(() => { soonTimer = undefined; void run() }, WHEN_IDLE_DELAY_MS)
      soonTimer.unref?.()
    },
    async checkNow() {
      if (!loadCredentials()) return
      // Cancel a pending drainSoon() — checkNow's own immediate, forced run makes it redundant,
      // and without this the debounced one firing 3s later would re-drain (harmlessly, but
      // pointlessly) right after this one already finished.
      if (soonTimer) { clearTimeout(soonTimer); soonTimer = undefined }
      await run({ force: true })
    },
    isDraining() {
      return draining
    },
    dispose() {
      stop()
      if (soonTimer) clearTimeout(soonTimer)
      if (activeScheduler === scheduler) activeScheduler = undefined
    },
  }
  activeScheduler = scheduler
  return scheduler
}

// A process-wide handle so surfaces that aren't wired to the host (the webview panel controller,
// the standalone `/api/org` route) can nudge the scheduler after a link/leave without threading
// it through every constructor.
let activeScheduler: ForwardScheduler | undefined

export function syncForwardSchedulerToLinkState(): void {
  activeScheduler?.syncToLinkState()
}
export function drainForwardQueueSoon(): void {
  activeScheduler?.drainSoon()
}
export function drainForwardQueueWhenIdle(): void {
  activeScheduler?.drainWhenIdle()
}
export async function checkForwardQueueNow(): Promise<void> {
  await activeScheduler?.checkNow()
}
/** False on an unlinked install (no scheduler running at all) as well as a linked, idle one. */
export function isForwardQueueDraining(): boolean {
  return activeScheduler?.isDraining() ?? false
}
