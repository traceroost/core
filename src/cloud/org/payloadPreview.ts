/**
 * Bridges a local `SessionSummaryCard` to a built `RollupPayload` and its `--explain-payload`
 * text (AL 03 / AL 04).
 *
 * This lives in `src/team/`, not `src/forward/` — `src/forward/` is a closed island that must
 * not import `SessionSummaryCard`. Here is where the card is read, field by field, into the
 * narrow `SessionRollupInput`.
 */

import { execFile } from 'child_process'
import { promisify } from 'util'
import { recordAction } from '../../actionLog'
import { classifySessionOutcome, createOutcomeRepoCache, type OutcomeRepoCache } from '../../gitOutcome'
import { deriveRepoKey, type RepoKeyResult } from '../../repoKey'
import { bareRepoName, resolveRepoName } from '../../repoName'
import { sessionRollupPayload, type SessionRollupInput } from '../forward/buildSessionRollup'
import { assertValidRollupPayload } from '../forward/validate'
import { stableStringify } from '../forward/preview'
import type { RollupPayload } from '../forward/schema'
import { loadCredentials } from './credentials'
import { sendsRepoNames, acceptsSessionField, REPO_NAME_OWNER_FORM } from './config'
import { wireSessionId } from '../forward/sessionRekey'
import { currentHostId, PREVIEW_HOST_ID } from './hostIdentity'
import type { SessionSummaryCard } from '../../summarizers/summarizerTypes'
import { sourceRankOf } from '../../traceIdentity'
import { computeTraceTiming } from '../../sessionTiming'
import { isPricedCallEntry } from '../../pricing'

const execFileAsync = promisify(execFile)

function cardToInput(card: SessionSummaryCard, sendCacheTtlSplit: boolean, sendSkills = false, sendTiming = false, sendCaptureGaps = false): SessionRollupInput {
  return {
    sessionId: card.sessionId,
    source: card.source,
    models: card.models,
    model: card.model,
    startTime: card.startTime,
    durationMs: card.durationMs,
    totalLlmCalls: card.totalLlmCalls,
    inputTokens: card.inputTokens,
    outputTokens: card.outputTokens,
    cacheReadTokens: card.cacheReadTokens,
    cacheCreateTokens: card.cacheCreateTokens,
    ...(sendCacheTtlSplit && card.cacheCreate1hTokens ? { cacheCreate1hTokens: card.cacheCreate1hTokens } : {}),
    errors: card.errors,
    toolCounts: card.toolCounts,
    filesChanged: card.filesChanged,
    filesWritten: card.filesWritten,
    loopSignals: (card.loopSignals ?? []).map(s => ({ type: s.type, severity: s.severity })),
    oneShotStats: card.oneShotStats,
    // One per model call: a timeline entry with token counts (a reply or error entry without them
    // is no call), at its own model or, when it names none, the card's.
    llmModels: (card.timeline ?? []).filter(isPricedCallEntry).map(t => t.model || card.model),
    dataSource: card.dataSource,
    initiator: card.initiator,
    language: card.language,
    languageSecondary: card.languageSecondary,
    filesChangedCount: card.filesChangedCount,
    linesAdded: card.linesAdded,
    linesRemoved: card.linesRemoved,
    conversationId: card.conversationId,
    sourceRank: sourceRankOf(card),
    // Only to a cloud that takes `skills` (its schema refuses an unknown field); hashed on the way out.
    ...(sendSkills && card.skills ? { skills: card.skills } : {}),
    // Only to a cloud that takes `timing`: four or five millisecond counts, derived from the timeline's
    // timestamps and durations, never from anything a person typed.
    ...(sendTiming ? timingField(card) : {}),
    // A log-file trace's record has no permission prompts: its wait is unknown, not zero.
    waitMeasured: card.dataSource === 'otel',
    // Only to a cloud that takes `capture_gaps`: fixed codes and counts (captureGaps.ts).
    ...(sendCaptureGaps && card.captureGaps?.length ? { captureGaps: card.captureGaps } : {}),
  }
}

function timingField(card: SessionSummaryCard): { timing?: NonNullable<SessionRollupInput['timing']> } {
  const timing = computeTraceTiming(card.timeline, card.durationMs)
  return timing ? { timing } : {}
}

async function currentBranch(cwd: string): Promise<string> {
  try {
    const stdout = await recordAction(cwd, 'Finding the current branch', 'git rev-parse --abbrev-ref HEAD', async () => {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 5000 })
      return stdout
    })
    return stdout.trim() || 'HEAD'
  } catch {
    return 'HEAD'
  }
}

/**
 * Memoizes the per-workspace git work `buildPayloadForCard` does — `deriveRepoKey`'s three `git`
 * subprocesses, the current-branch lookup, and `classifySessionOutcome`'s repo-root/trunk-ref
 * resolution — across many sessions that share a workspace. A developer's sessions cluster in a
 * handful of repos, so reconciling a real backlog without this recomputes the same root commit,
 * shallow-clone check, and trunk ref once per *session* instead of once per distinct workspace.
 * Scoped to whatever call site creates one (see `panelController.ts`'s reconcile loop) — nothing
 * here is cached across separate reconcile runs, so a mid-history branch change or repo move is
 * still picked up next time. (Without it a reconcile over a long history re-ran the per-repo git
 * work — trunk ref, remote, repo key — once per session instead of once per repo.)
 */
export interface PayloadBuildCache {
  repoKey(workspace: string, orgId: string): Promise<RepoKeyResult>
  branch(root: string): Promise<string>
  /** The repo's `owner/repo` name (`repoName.ts`); asked only when the member agreed to send names. */
  repoName(root: string): Promise<string | undefined>
  outcome: OutcomeRepoCache
}

export function createPayloadBuildCache(): PayloadBuildCache {
  const repoKeys = new Map<string, Promise<RepoKeyResult>>()
  const branches = new Map<string, Promise<string>>()
  return {
    repoKey(workspace: string, orgId: string) {
      const cacheKey = `${orgId} ${workspace}`
      let p = repoKeys.get(cacheKey)
      if (!p) { p = deriveRepoKey(workspace, orgId); repoKeys.set(cacheKey, p) }
      return p
    },
    branch(root: string) {
      let p = branches.get(root)
      if (!p) { p = currentBranch(root); branches.set(root, p) }
      return p
    },
    // resolveRepoName memoizes across calls itself; nothing more to share per build.
    repoName: resolveRepoName,
    outcome: createOutcomeRepoCache(),
  }
}

export interface PayloadForCard {
  payload: RollupPayload
  /** Set when the workspace's repository couldn't be keyed (not a git repo, a shallow clone, or
   *  no discoverable root commit). `payload` is still complete and still gets sent — just without
   *  repo grouping, never with a fake hash. */
  ungroupedReason?: 'not-a-repo' | 'shallow-clone' | 'no-root-commit'
}

/**
 * Builds the exact `RollupPayload` for one session. Used by both the panel's payload preview and
 * the forwarding queue — so what the panel shows is byte-identical to what is enqueued.
 *
 * When no team is linked, hashes are derived under a placeholder org salt so the preview is
 * representative; nothing is ever sent.
 */
// Mirrors reconciliationService.ts's ACTIVE_GRACE_MS (own copy, same reasoning as
// dashboardPanel.ts's GIT_OUTCOME_ACTIVE_GRACE_MS) -- classifying a session this instant, seconds
// after it ended, has had no realistic chance to be committed yet. gitOutcome.ts's classifyFile
// reads uncommitted content as 'abandoned' regardless of *why* it's uncommitted, so without this
// the very first payload built for almost every session -- the one built here, on the
// store.onUpdate/runLogScan path, before reconciliationService's background watcher has had a
// chance to run -- reported 'abandoned' for a change the developer simply hadn't committed yet in
// the last few seconds. That eventually self-corrected once the watcher noticed the real commit
// and re-forwarded, but Cloud showed the wrong reason for every session's first couple of minutes.
// Reused for both `buildPayloadForCard` callers (the enqueue path and the content-change path),
// so grace applies wherever a payload is actually built, not only where it happens to get called
// from -- not reused *from* reconciliationService directly, since that module's own grace path
// requires a live ReconciliationService instance this one doesn't have.
const OUTCOME_GRACE_MS = 2 * 60_000

// See backgroundWatcher.ts's WatchableSession.endTime doc comment -- a session still being
// written to has no fixed end yet, so `durationMs` there tracks "elapsed so far," which keeps
// this at effectively "now" (always within grace) for as long as the session keeps growing.
function sessionEndedWithinGrace(card: SessionSummaryCard): boolean {
  const endTime = Date.parse(card.startTime) + card.durationMs
  return Date.now() - endTime < OUTCOME_GRACE_MS
}

export async function buildPayloadForCard(card: SessionSummaryCard, cache?: PayloadBuildCache, revision?: number): Promise<PayloadForCard> {
  const creds = loadCredentials()
  const orgId = creds?.orgId ?? 'unlinked-preview'
  // No workspace recorded → no repository: never the repo this process happens to run in.
  const workspace = card.workspace || card.projectPath || ''

  const rk: Awaited<ReturnType<typeof deriveRepoKey>> = !workspace
    ? { ok: false, reason: 'not-a-repo' }
    : cache ? await cache.repoKey(workspace, orgId) : await deriveRepoKey(workspace, orgId)

  // The repo's `owner/repo` name, only for a member who agreed to send repository names (the
  // cloud re-checks). Unlinked, the preview shows it, as a new link sends it unless the box is
  // cleared. A cloud that doesn't take the owner form gets the bare repo (as wirePayload sends it).
  const sendRepoName = sendsRepoNames(creds)
  const fullRepoName = rk.ok && sendRepoName
    ? await (cache ? cache.repoName(rk.ctx.root) : resolveRepoName(rk.ctx.root))
    : undefined
  const repoName = fullRepoName && !acceptsSessionField(creds, REPO_NAME_OWNER_FORM)
    ? bareRepoName(fullRepoName)
    : fullRepoName

  const inGrace = sessionEndedWithinGrace(card)
  const outcome = inGrace || !workspace ? null : await classifySessionOutcome(workspace, card.filesChanged ?? [], cache?.outcome)
  const payload = sessionRollupPayload(cardToInput(card, acceptsSessionField(creds, 'tokens_cache_create_1h'), acceptsSessionField(creds, 'skills'), acceptsSessionField(creds, 'timing'), acceptsSessionField(creds, 'capture_gaps')), {
    repoKey: rk.ok ? rk.ctx : undefined,
    // The branch the agent recorded when the turn ran — never the repo's current HEAD, which a
    // re-forward days later would read as wherever the developer is now (a feature-branch turn
    // re-attributed to main). Unknown → no branch at all.
    branch: rk.ok && card.gitBranch ? card.gitBranch : undefined,
    repoName,
    outcome: inGrace ? 'in_progress' : outcome?.overall,
    revision,
    // Unlinked: a placeholder, like the org salt above — and no host-id file is written.
    hostId: creds ? currentHostId() : PREVIEW_HOST_ID,
  })
  // A trace the cloud already holds for someone else goes out under this owner's own id
  // (sessionRekey.ts); every other one keeps its plain id.
  if (creds && payload.session) payload.session.session_id = wireSessionId(creds, payload.session.session_id)
  assertValidRollupPayload(payload)
  return rk.ok ? { payload } : { payload, ungroupedReason: rk.reason }
}

/** Just the wire bytes — no prose. The panel already shows the sent/never-sent promise and the
 *  linked/unlinked state as their own UI elements; repeating them as text here only pushed the
 *  actual JSON further down. */
export async function buildPayloadPreviewText(card: SessionSummaryCard): Promise<string> {
  const result = await buildPayloadForCard(card)
  return stableStringify(result.payload)
}

/**
 * Same as `buildPayloadPreviewText`, but for several sessions at once, sharing one
 * `PayloadBuildCache` across all of them — the expensive part of building a payload (three `git`
 * subprocesses in `deriveRepoKey`, another for the current branch, more inside
 * `classifySessionOutcome`) is per-*workspace*, not per-session, and a developer's recent
 * sessions typically cluster in one or two repos. Without a shared cache (the single-session
 * `buildPayloadPreviewText` never gets one — it's only ever called for the panel's own "show the
 * payload" button, always for just the most recent session, so caching across calls was never
 * worth it there) this is what made the panel's payload preview slow: every click re-ran every
 * `git` subprocess from scratch for that one session. Batching several sessions behind one cache
 * turns that around — the first session pays the real cost, every session after it that shares a
 * workspace is nearly free.
 *
 * Runs the batch concurrently (`Promise.all`), which is safe with this cache: each cache method
 * stores the in-flight `Promise` itself the moment it's first requested, before any `await`, so
 * two concurrent calls for the same workspace key both find and await the one promise already in
 * flight rather than racing to start the same `git` subprocess twice.
 */
export async function buildPayloadPreviewTexts(cards: SessionSummaryCard[]): Promise<string[]> {
  const cache = createPayloadBuildCache()
  const results = await Promise.all(cards.map((card) => buildPayloadForCard(card, cache)))
  return results.map((r) => stableStringify(r.payload))
}
