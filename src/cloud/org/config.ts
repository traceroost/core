/**
 * TraceRoost Cloud — org link configuration and credential shape.
 *
 * Everything in `src/cloud/org/` is the *client* half of TraceRoost Cloud. None of it runs, makes
 * a request, or reads anything unless an org has been explicitly linked (see `credentials.ts`).
 * An unlinked install never touches the network — that is the invariant AL 01 exists to protect,
 * and it is enforced structurally here: `orgEndpoint()` is only ever read after `loadCredentials()`
 * has returned a non-null value.
 */

import { loadSelectedEnvironment } from './environmentSelection'

/** The hosted TraceRoost Cloud service's real environments — mirrors `cloud/infra`'s Pulumi
 *  stacks exactly (`Pulumi.test.yaml`, `Pulumi.stage.yaml`, `Pulumi.prod.yaml`). Production has
 *  no subdomain: `cloud`'s prod stack CNAMEs the bare apex, not `app.`. */
export type OrgEnvironment = 'production' | 'stage' | 'test'

export const ORG_ENDPOINTS: Record<OrgEnvironment, string> = {
  production: 'https://traceroost.com',
  stage: 'https://stage.traceroost.com',
  test: 'https://test.traceroost.com',
}

const DEFAULT_ORG_ENVIRONMENT: OrgEnvironment = 'stage'

export function isOrgEnvironment(v: string): v is OrgEnvironment {
  return v === 'production' || v === 'stage' || v === 'test'
}

/** Where `resolveOrgEnvironment()` got its answer from, surfaced so the Org panel can explain
 *  itself (e.g. "test — set by .env" vs "test — chosen in this panel") and know whether its own
 *  picker should even be enabled (it can't override `env-url`/`env-var`/`release`). */
export type EnvironmentSource = 'env-url' | 'env-var' | 'selected' | 'default' | 'release'

export interface ResolvedEnvironment {
  endpoint: string
  /** The known environment this endpoint matches, or `'custom'` when `TRACEROOST_ORG_URL` points
   *  somewhere outside `ORG_ENDPOINTS` (e.g. `cloud`'s own `pnpm dev` on localhost). */
  environment: OrgEnvironment | 'custom'
  source: EnvironmentSource
}

/**
 * Resolves in order: a release build (locked to production, full stop — see below), then an
 * explicit full URL (`TRACEROOST_ORG_URL`, for pointing at `cloud`'s own `pnpm dev` on
 * localhost, or any other one-off target), then a named environment
 * (`TRACEROOST_ORG_ENV=test|stage|production`, settable via `.env` for `pnpm run local`), then a
 * selection persisted from the Org panel (`environmentSelection.ts`), then
 * `DEFAULT_ORG_ENVIRONMENT` (`stage`). A non-release (development) build therefore talks to the
 * stage stack unless told otherwise; only a release build is pinned to production.
 *
 * Only ever consulted pre-link (every call site for a linked machine passes `creds.endpoint`
 * explicitly instead) — so this, and the picker behind step four, only ever affects an unlinked
 * install, matching AL 01: a linked machine already trusts whatever server issued its token.
 */
export function resolveOrgEnvironment(): ResolvedEnvironment {
  // Environment selection (the picker, TRACEROOST_ORG_ENV, TRACEROOST_ORG_URL) exists for
  // developing and testing TraceRoost Cloud itself, never for a real install. `TRACEROOST_RELEASE_BUILD`
  // is baked in by esbuild.js at build time for both real release paths (`vscode:prepublish` and
  // `prepublishOnly`, both → `pnpm run package`) — not read from the real environment at runtime —
  // so a shipped install can't be pointed anywhere but production by setting a shell/`.env` var.
  if (process.env.TRACEROOST_RELEASE_BUILD) {
    return { endpoint: ORG_ENDPOINTS.production, environment: 'production', source: 'release' }
  }
  const fromUrl = process.env.TRACEROOST_ORG_URL?.trim()
  if (fromUrl) {
    const endpoint = stripTrailingSlash(fromUrl)
    const known = (Object.keys(ORG_ENDPOINTS) as OrgEnvironment[]).find(
      (k) => ORG_ENDPOINTS[k] === endpoint,
    )
    return { endpoint, environment: known ?? 'custom', source: 'env-url' }
  }
  const fromEnvName = process.env.TRACEROOST_ORG_ENV?.trim().toLowerCase()
  if (fromEnvName && isOrgEnvironment(fromEnvName)) {
    return { endpoint: ORG_ENDPOINTS[fromEnvName], environment: fromEnvName, source: 'env-var' }
  }
  const selected = loadSelectedEnvironment()
  if (selected) {
    return { endpoint: ORG_ENDPOINTS[selected], environment: selected, source: 'selected' }
  }
  return { endpoint: ORG_ENDPOINTS[DEFAULT_ORG_ENVIRONMENT], environment: DEFAULT_ORG_ENVIRONMENT, source: 'default' }
}

export function orgEndpoint(): string {
  return resolveOrgEnvironment().endpoint
}

function stripTrailingSlash(u: string): string {
  return u.endsWith('/') ? u.slice(0, -1) : u
}

/** OAuth endpoints on the Cloud service, per SA 03 (the PKCE authorization server). */
export function authorizeUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/oauth/authorize`
}
export function tokenUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/oauth/token`
}
export function deviceCodeUrl(endpoint = orgEndpoint()): string {
  // Matches `cloud/src/app/oauth/device/code/route.ts` — not `/oauth/device` (that path 404s;
  // `/oauth/device` is only the browser-facing verification page).
  return `${endpoint}/oauth/device/code`
}
export function revokeUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/oauth/revoke`
}
/** The ingest endpoint AL 04 drains its queue to. Named here so there is one list of every
 *  URL the client can ever contact — a reviewer auditing "what can this thing reach" reads
 *  this file and nothing else. */
export function ingestUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/api/ingest`
}

/** The batched variant of `ingestUrl` — several rollups per request instead of one, so a large
 *  forwarding-queue backlog drains in a handful of round trips. See sender.ts's `postBatch`. */
export function batchIngestUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/api/ingest/batch`
}

/** One chunk of the trace manifest (stable trace identity) — the trace keys this install still
 *  holds for one settled window. See forward/traceManifest.ts. */
export function manifestUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/api/ingest/manifest`
}

/** The org's own pricing table — see pricingSync.ts. */
export function ratesUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/api/rates/effective`
}

/** Resolves a Repeat work cluster's repo hash + key back to its raw session ids —
 *  see clusterResolve.ts and the `traceroost cluster` CLI command. */
export function clusterResolveUrl(endpoint = orgEndpoint()): string {
  return `${endpoint}/api/clusters/resolve`
}

/** The OAuth client id the CLI/extension identifies as. Public by design — PKCE is what
 *  secures the exchange, not a client secret (there is none). */
export const OAUTH_CLIENT_ID = 'traceroost-client'

// No OAuth `scope` is requested. The service issues one kind of machine token and doesn't record
// or enforce scopes, so asking for a list of them promised a restriction nothing implemented. What
// a linked machine's token can reach is exactly the endpoints named in this file: ingest (write),
// and its own roster row, install count, org pricing table and cluster resolution (read) — each
// scoped server-side to the token's own org/member/install. See CLOUD_ARCHITECTURE.md.

/**
 * The on-disk credential for a linked machine. Written only by `credentials.ts`, only after a
 * completed link, with user-only permissions. Contains no key material — `repo_key` (AL 02) is
 * derived from the local clone on demand and never stored.
 */
/** See `OrgCredentials.repoNamesConsent`. */
export type RepoNamesConsent = 'granted' | 'declined' | 'unasked'

/** Whether a rollup may carry `session.repo_name` under this credential: the member granted it
 *  and the org hasn't turned repo names off. Unlinked (`null`), the preview shows the name a new
 *  link would send. Checked when a payload is built and again when it is sent (sender.ts), so a
 *  name queued before the answer changed never leaves the machine. */
export function sendsRepoNames(
  creds: { repoNamesConsent?: RepoNamesConsent; repoNamesAllowed?: boolean } | null,
): boolean {
  if (!creds) return true
  return creds.repoNamesConsent === 'granted' && creds.repoNamesAllowed !== false
}

/** The `accepts_session_fields` entry by which a cloud says `session.repo_name` may be
 *  `owner/repo` (`src/repoName.ts`). Not a field of its own: without it, the name goes bare. */
export const REPO_NAME_OWNER_FORM = 'repo_name.owner'

/** Whether this credential's cloud accepts the optional rollup `session` field `field`
 *  (`/api/roster/me`'s `accepts_session_fields`): the rollup schema refuses an unknown field, so a
 *  rollup carries one only for a cloud that lists it. Unlinked (`null`), the preview shows it. */
export function acceptsSessionField(creds: { acceptsSessionFields?: string[] } | null, field: string): boolean {
  if (!creds) return true
  return creds.acceptsSessionFields?.includes(field) === true
}

export interface OrgCredentials {
  /** Base URL of the service that issued this credential. */
  endpoint: string
  /** Organisation the machine is linked to. Opaque; assigned by the service. */
  orgId: string
  /** This specific linked install's id, assigned by the service at link time — a fresh one is
   *  minted on every link, even a re-link to the same org from the same machine (see
   *  `deliveryLedger.ts`'s `scopedKey`, which is keyed on this, not `orgId`, for exactly that
   *  reason). Optional: a credential written before this field existed simply lacks it until
   *  `ensureInstallId` (`credentials.ts`) backfills it via a token refresh — never a reason to
   *  reject an otherwise-valid credential file. */
  installId?: string
  /** Human-readable org name, cached from the link response for offline display. */
  orgName: string
  /** This member's id, assigned by the service at link time — never chosen locally (AL 02). */
  memberId: string
  /** This member's own login email, cached from the link response for offline display. Reading
   *  it back is not a roster leak — it's always this machine's own member row (AL 02). Optional:
   *  a credential written before this field existed simply lacks it until `refreshOrgNameIfStale`
   *  backfills it — never a reason to reject an otherwise-valid credential file. */
  email?: string
  /** This member's role in the org, cached for offline display. The server is authoritative.
   *  (A credential file from before cloud's `lead` → `admin` rename says `lead`/`member`;
   *  `credentials.ts` reads those as `admin`/`developer`.) */
  role: 'admin' | 'developer'
  /** Whether this org lets a member see their own numbers in the team view. Display-only cache. */
  perDeveloperVisibility: boolean
  /** The org's "who sees what about you" paragraph from `/api/roster/me`
   *  (`teammate_visibility_summary`). Display-only cache; absent from an older cloud. */
  teammateVisibilitySummary?: string
  /** This member's answer to "send repository names?" (`/api/roster/me`'s `repo_names_consent`):
   *  `granted`, `declined`, or `unasked` when the cloud has the setting but the member linked before
   *  it and hasn't answered (the Org panel and `traceroost org repo-names` ask). Absent: an older
   *  cloud without the setting, or not fetched yet. A rollup carries `session.repo_name` only for
   *  `granted`; the cloud re-checks the answer before storing one. */
  repoNamesConsent?: RepoNamesConsent
  /** Whether the org lets machines send repository names at all (`/api/roster/me`'s
   *  `repo_names_allowed`, an admin's switch, default on). `false` overrides `repoNamesConsent`.
   *  Absent: an older cloud, read as allowed (it has no switch; `repoNamesConsent` still gates). */
  repoNamesAllowed?: boolean
  /** The optional rollup `session` fields the cloud accepts (`/api/roster/me`'s
   *  `accepts_session_fields`, e.g. `tokens_cache_create_1h`). Absent: an older cloud, which is
   *  sent none of them (acceptsSessionField). */
  acceptsSessionFields?: string[]
  /** OAuth tokens. `accessToken` is short-lived; `refreshToken` is used by AL 04's sender. */
  accessToken: string
  refreshToken: string
  /** How many times `refreshToken` was presented without a definite answer (tokenRefresh.ts) —
   *  dropped whenever a new pair is saved. */
  unansweredRefreshes?: number
  /** Unix ms at which `accessToken` expires. */
  accessTokenExpiresAt: number
  /** When this machine was linked, ISO 8601. */
  linkedAt: string
}
