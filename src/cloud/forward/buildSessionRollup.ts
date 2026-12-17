/**
 * Builds a `SessionRollup` (AL 03).
 *
 * This function names every output field explicitly. There is no spread of the input, no
 * `Omit<>`, no `JSON.parse(JSON.stringify(...))`. Spreading the session object and deleting keys
 * is the exact failure mode this whole design exists to prevent — a field added to the source
 * type later would silently start being sent.
 *
 * `src/forward/` must not import `SessionSummaryCard` (that type carries prompts, completions and
 * diffs). The input is the narrow structural interface below; a real `SessionSummaryCard`
 * satisfies it, but the coupling is one-way and the compiler enforces that only these fields are
 * reachable from here.
 *
 * All hashing happens here, in the builder — never at the transport layer. A record never exists
 * in memory in unhashed form beyond this call.
 */

import * as crypto from 'crypto'
import {
  SCHEMA_VERSION,
  toWireAgent,
  toWireLanguage,
  toWireLoopSignal,
  toWireModel,
  toWireOutcome,
  toWireSeverity,
  toWireToolName,
  type RollupPayload,
  type SessionRollup,
  type WireLoopSignalEntry,
  type WireModelUse,
  type WireSkills,
  type WireTiming,
  type WireCaptureGap,
} from './schema'
import type { TraceSkills } from '../../claudeSkills'
import type { TraceTiming } from '../../sessionTiming'
import { CAPTURE_GAP_CODES, type CaptureGap } from '../../captureGaps'
import {
  repoHash,
  branchHash,
  fileHash,
  repoKeyFingerprint,
  authorHash,
  skillHash,
  type RepoKeyContext,
} from '../../repoKey'
import { toUuid } from '../../traceIdentity'

/** The only fields of a session the builder is allowed to see. Every one is a scalar, an enum,
 *  a number, or an array of paths/enums — nothing that can hold free text. */
export interface SessionRollupInput {
  sessionId: string
  source: string
  models?: string[]
  model: string
  startTime: string
  durationMs: number
  totalLlmCalls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  /** Of cacheCreateTokens, the one-hour writes; set by the caller only for a cloud that accepts
   *  `session.tokens_cache_create_1h`. */
  cacheCreate1hTokens?: number
  errors: number
  toolCounts: Record<string, number>
  filesChanged: string[]
  filesWritten?: string[]
  loopSignals?: Array<{ type: string; severity: 'warning' | 'critical' }>
  oneShotStats?: { filesConsidered: number; oneShotFiles: number; totalEdits: number }
  /** Per-LLM-entry model tags, if the timeline is loaded — used only for per-model call counts. */
  llmModels?: string[]
  dataSource: 'otel' | 'log'
  initiator?: 'user' | 'agent' | 'api'
  /** The conversation this trace (one turn) belongs to — the agent's conversation/transcript id,
   *  see `SessionSummaryCard.conversationId`. Lets the server group a conversation's turns the way
   *  the local conversation marker does. Sent only as a hash. */
  conversationId?: string
  /** Allowlisted language ids (src/language.ts) — fixed-choice labels, never free text. */
  language?: string
  languageSecondary?: string | null
  /** Agent-authored change size (src/editStats.ts) — counts only. */
  filesChangedCount?: number
  linesAdded?: number
  linesRemoved?: number
  /** Source rank of this snapshot (src/traceIdentity.ts's `sourceRankOf`) — an integer 1–3,
   *  nothing else; anything outside that range is clamped into it. */
  sourceRank: number
  /** The trace's skills (claudeSkills.ts). Names stay here: only their keyed hashes and counts
   *  are sent (wireSkills). Set by the caller only for a cloud that accepts `skills`. */
  skills?: TraceSkills
  /** Where the duration went (sessionTiming.ts). Set by the caller only for a cloud that accepts
   *  `timing`. */
  timing?: TraceTiming
  /** False when the trace's record can't show permission prompts (a log-file trace): its timing
   *  then goes without wait_ms. Default true. */
  waitMeasured?: boolean
  /** Where the trace's own record is damaged or cut short (captureGaps.ts). Set by the caller only
   *  for a cloud that accepts `capture_gaps`. */
  captureGaps?: CaptureGap[]
}

export interface BuildContext {
  /** The sending host's id (`src/cloud/org/hostIdentity.ts`) — a random UUID, sent as
   *  `session.host_id` so a trace manifest only ever retires this host's own rows. */
  hostId: string
  /** Absent when the workspace's repository can't be keyed (not a git repo, a shallow clone, or
   *  no discoverable root commit) — the rollup is still built, just without repo grouping. */
  repoKey?: RepoKeyContext
  /** Meaningless without `repoKey`; ignored when it's absent. */
  branch?: string
  /** The repo's `owner/repo` name (`src/repoName.ts`), already in wire form. Set by the caller only when
   *  the member agreed to send repository names; meaningless (and dropped) without `repoKey`. */
  repoName?: string
  /** This machine's `git config user.email` for the workspace, if resolvable — the same value
   *  used elsewhere to scope AL 05's local attribution to "commits I authored"
   *  (`attribution/index.ts`'s `localGitEmail()`). Meaningless without `repoKey`; ignored when
   *  either is absent. Hashed into `member_author_hash` so the server can match this member's own
   *  commits by author fingerprint instead of by "whichever install reported it" — see AL 04 /
   *  cloud's docs/decisions/0005-commit-author-fingerprint-matching.md. */
  authorEmail?: string
  /** git-outcome verdict for the session, if known (`productive` / `reverted` / …). */
  outcome?: string
  /** This session's current durable revision number, if known (live trace reconciliation) -- see
   *  `SessionRollup.revision`'s doc comment. */
  revision?: number
}

/** Re-exported from the local trace-identity module (the canonical keys are minted with it) — see
 *  src/traceIdentity.ts. */
export { toUuid }

/** Plain sha256 — deliberately not the repo_key-derived HMAC repoHash/branchHash/fileHash use.
 *  A conversationId is already an opaque, high-entropy token (a uuid, or an OTEL trace id), not a
 *  guessable path, so there is nothing for an org-scoped salt to protect against here. */
function sha256Hex(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex')
}

function perModelCalls(input: SessionRollupInput): WireModelUse[] | undefined {
  // Prefer real per-entry counts when the timeline is loaded.
  if (input.llmModels && input.llmModels.length > 0) {
    const counts = new Map<string, number>()
    for (const m of input.llmModels) {
      const key = toWireModel(m || input.model || 'other')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([model, calls]) => ({ model, calls }))
  }
  // Otherwise: attribute every call to the primary model, and list any secondaries at 0.
  const primary = toWireModel(input.model || input.models?.[0] || 'other')
  const out: WireModelUse[] = [{ model: primary, calls: nonNegInt(input.totalLlmCalls) }]
  for (const m of (input.models ?? []).slice(1, 16)) {
    const w = toWireModel(m)
    if (w !== primary && !out.some(e => e.model === w)) out.push({ model: w, calls: 0 })
  }
  return out
}

function wireToolCalls(toolCounts: Record<string, number>): Record<string, number> | undefined {
  const merged = new Map<string, number>()
  for (const [tool, count] of Object.entries(toolCounts ?? {})) {
    if (!Number.isFinite(count) || count <= 0) continue
    const key = toWireToolName(tool)
    merged.set(key, (merged.get(key) ?? 0) + Math.round(count))
  }
  if (merged.size === 0) return undefined
  // Schema caps tool_calls at 32 properties — keep the busiest.
  const top = [...merged.entries()].sort((a, b) => b[1] - a[1]).slice(0, 32)
  return Object.fromEntries(top)
}

function wireLoopSignals(signals: SessionRollupInput['loopSignals']): WireLoopSignalEntry[] | undefined {
  if (!signals || signals.length === 0) return undefined
  const out: WireLoopSignalEntry[] = []
  for (const s of signals.slice(0, 32)) {
    const signal = toWireLoopSignal(s.type)
    if (!signal) continue
    out.push({ signal, severity: toWireSeverity(s.severity) })
  }
  return out.length > 0 ? out : undefined
}

function wireFileHashes(input: SessionRollupInput, ctx: RepoKeyContext): string[] | undefined {
  const seen = new Set<string>()
  for (const p of [...(input.filesChanged ?? []), ...(input.filesWritten ?? [])]) {
    const h = fileHash(ctx, p)
    if (h) seen.add(h)
    if (seen.size >= 2000) break
  }
  return seen.size > 0 ? [...seen] : undefined
}

/** Builds the `SessionRollup` record for one session. */
export function buildSessionRollup(input: SessionRollupInput, ctx: BuildContext): SessionRollup {
  const rk = ctx.repoKey
  const rollup: SessionRollup = {
    session_id: toUuid(input.sessionId),
    agent: toWireAgent(input.source),
    started_at: normalizeTimestamp(input.startTime),
    duration_ms: nonNegInt(input.durationMs),
    turns: nonNegInt(input.totalLlmCalls),
    tokens_in: nonNegInt(input.inputTokens),
    tokens_out: nonNegInt(input.outputTokens),
    tokens_cache_read: nonNegInt(input.cacheReadTokens),
    tokens_cache_create: nonNegInt(input.cacheCreateTokens ?? 0),
    // cost_usd is deliberately not sent — cloud computes it itself, server-side, from an org's own
    // editable pricing table (0022_pricing_rates.sql in traceroost/cloud) rather than trusting a
    // number from the client. See src/pricing.ts's setCloudRateOverrides for the other half of
    // this: a linked install can now *read* that same table back to price its own local display.
    errors: nonNegInt(input.errors),
    outcome: ctx.outcome ? toWireOutcome(ctx.outcome) : 'unknown',
    data_source: input.dataSource,
    source_rank: wireSourceRank(input.sourceRank),
    host_id: ctx.hostId,
  }
  if (input.initiator) rollup.initiator = input.initiator
  if (input.conversationId) rollup.conversation_hash = sha256Hex(input.conversationId)
  const language = toWireLanguage(input.language)
  if (language) {
    rollup.language = language
    const secondary = toWireLanguage(input.languageSecondary)
    if (secondary && secondary !== 'none' && secondary !== 'no_files' && secondary !== language) rollup.language_secondary = secondary
  }
  // Change size: counts only. files_changed falls back to the distinct filesChanged count.
  const filesChangedCount = input.filesChangedCount ?? new Set(input.filesChanged ?? []).size
  rollup.files_changed = nonNegInt(filesChangedCount)
  if (typeof input.linesAdded === 'number') rollup.lines_added = nonNegInt(input.linesAdded)
  if (typeof input.linesRemoved === 'number') rollup.lines_removed = nonNegInt(input.linesRemoved)
  if (ctx.revision && ctx.revision > 0) rollup.revision = Math.round(ctx.revision)
  // Of the cache writes, the one-hour ones (a count, never more than the writes themselves).
  if ((input.cacheCreate1hTokens ?? 0) > 0) {
    rollup.tokens_cache_create_1h = Math.min(nonNegInt(input.cacheCreate1hTokens ?? 0), rollup.tokens_cache_create ?? 0)
  }

  if (rk) {
    rollup.repo_hash = repoHash(rk)
    if (ctx.repoName) rollup.repo_name = ctx.repoName
    if (ctx.branch) rollup.branch_hash = branchHash(rk, ctx.branch)
  }

  const models = perModelCalls(input)
  if (models && models.length > 0) rollup.models = models

  const toolCalls = wireToolCalls(input.toolCounts)
  if (toolCalls) rollup.tool_calls = toolCalls

  const fileHashes = rk ? wireFileHashes(input, rk) : undefined
  if (fileHashes) rollup.file_hashes = fileHashes

  if (input.oneShotStats && input.oneShotStats.filesConsidered > 0) {
    rollup.one_shot = {
      files_edited: nonNegInt(input.oneShotStats.filesConsidered),
      files_first_pass: nonNegInt(input.oneShotStats.oneShotFiles),
    }
  }

  const loopSignals = wireLoopSignals(input.loopSignals)
  if (loopSignals) rollup.loop_signals = loopSignals

  const skills = wireSkills(input.skills, rk)
  if (skills) rollup.skills = skills

  const timing = wireTiming(input.timing, rollup.duration_ms, input.waitMeasured ?? true)
  if (timing) rollup.timing = timing

  const gaps = wireCaptureGaps(input.captureGaps)
  if (gaps) rollup.capture_gaps = gaps

  return rollup
}

/** Wraps one session rollup as a complete `RollupPayload`. */
export function sessionRollupPayload(input: SessionRollupInput, ctx: BuildContext): RollupPayload {
  return {
    schema_version: SCHEMA_VERSION,
    ...(ctx.repoKey ? { repo_key_fp: repoKeyFingerprint(ctx.repoKey) } : {}),
    ...(ctx.repoKey && ctx.authorEmail ? { member_author_hash: authorHash(ctx.repoKey, ctx.authorEmail) } : {}),
    session: buildSessionRollup(input, ctx),
  }
}

/** The schema allows only 1–3; a non-finite rank reads as the lowest (it can never outrank a
 *  real snapshot). */
function wireSourceRank(rank: number): 1 | 2 | 3 {
  if (!Number.isFinite(rank)) return 1
  return Math.min(3, Math.max(1, Math.round(rank))) as 1 | 2 | 3
}

// Mirrors #/$defs/count's `maximum` in schema/rollup.v1.json. A session that legitimately
// exceeds this (or has a bad count from an upstream bug) must still be sent — clamping loses a
// little precision on one field; letting assertValidRollupPayload reject the whole payload loses
// the entire session, forever, with no retry path (see enqueueSession.ts's catch).
const MAX_COUNT = 100_000_000
function nonNegInt(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_COUNT, Math.round(n)) : 0
}
function normalizeTimestamp(t: string): string {
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString()
}

const MAX_SKILL_ITEMS = 64
const MAX_SKILL_LOADS = 100_000

/**
 * `session.skills`: counts, and the skills as keyed hashes (repoKey.ts's skillHash) only. A
 * skill's name, path, description and body never leave the machine. `own` lists the repo's and
 * the developer's own skills (the only ones they can remove); plugin and built-in skills appear
 * only in `loaded`, by hash, and in the counts. Without a repo key there is nothing to key a hash
 * with, so only the counts are sent.
 */
export function wireSkills(s: TraceSkills | undefined, rk: RepoKeyContext | undefined): WireSkills | undefined {
  if (!s) return undefined
  const out: WireSkills = {
    listed: nonNegInt(s.available.length),
    description_tokens: nonNegInt(s.descriptionTokens),
    load_count: nonNegInt(s.loads.length),
  }
  if (!rk) return out
  const own = s.available
    .filter((a): a is typeof a & { scope: 'project' | 'user' } => a.scope === 'project' || a.scope === 'user')
    .slice(0, MAX_SKILL_ITEMS)
    .map(a => ({ skill_hash: skillHash(rk, a.name), scope: a.scope, description_tokens: nonNegInt(a.descriptionTokens) }))
  if (own.length > 0) out.own = own
  const byName = new Map<string, { scope: TraceSkills['loads'][number]['scope']; loads: number; tokens: number; known: boolean }>()
  for (const l of s.loads) {
    const e = byName.get(l.name) ?? { scope: l.scope, loads: 0, tokens: 0, known: false }
    e.loads++
    if (l.tokens !== null) { e.tokens += l.tokens; e.known = true }
    byName.set(l.name, e)
  }
  const loaded = [...byName.entries()].slice(0, MAX_SKILL_ITEMS).map(([name, e]) => ({
    skill_hash: skillHash(rk, name),
    scope: e.scope,
    loads: Math.min(MAX_SKILL_LOADS, Math.max(1, e.loads)),
    ...(e.known ? { tokens: nonNegInt(e.tokens) } : {}),
  }))
  if (loaded.length > 0) out.loaded = loaded
  return out
}

/**
 * `session.timing`: milliseconds only. The three parts are re-fitted to the rollup's own
 * duration_ms here, so the sum holds on the wire even when the count clamp trimmed the duration.
 * Without `waitMeasured` (a log-file trace, whose record has no permission prompts) wait_ms is left
 * out rather than sent as 0, and active_ms holds whatever waiting there was.
 */
export function wireTiming(t: TraceTiming | undefined, durationMs: number, waitMeasured = true): WireTiming | undefined {
  if (!t || durationMs <= 0) return undefined
  const idle = Math.min(nonNegInt(t.idleMs), durationMs)
  if (!waitMeasured) {
    const out: WireTiming = { active_ms: durationMs - idle, idle_ms: idle }
    if (t.modelMs !== undefined) out.model_ms = Math.min(nonNegInt(t.modelMs), durationMs)
    if (t.toolMs !== undefined) out.tool_ms = Math.min(nonNegInt(t.toolMs), durationMs)
    return out
  }
  const wait = Math.min(nonNegInt(t.waitMs), durationMs - idle)
  const out: WireTiming = { active_ms: durationMs - idle - wait, wait_ms: wait, idle_ms: idle }
  if (t.modelMs !== undefined) out.model_ms = Math.min(nonNegInt(t.modelMs), durationMs)
  if (t.toolMs !== undefined) out.tool_ms = Math.min(nonNegInt(t.toolMs), durationMs)
  return out
}

const MAX_GAP_COUNT = 1_000_000

/** `session.capture_gaps`: the known codes only, once each, counts clamped to the schema's range. */
export function wireCaptureGaps(gaps: readonly CaptureGap[] | undefined): WireCaptureGap[] | undefined {
  if (!gaps || gaps.length === 0) return undefined
  const out: WireCaptureGap[] = []
  for (const code of CAPTURE_GAP_CODES) {
    const g = gaps.find(x => x.code === code)
    if (!g) continue
    const count = Math.min(MAX_GAP_COUNT, nonNegInt(g.count))
    if (count > 0) out.push({ code, count })
  }
  return out.length > 0 ? out : undefined
}
