import { signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import { vscode, goToHelp } from '../../state'
import { useDialog } from '../../a11y'
import { IconWarning } from '../../icons'

// ── The one description of the payload promise ──────────────────────────────
// Mirrors src/cloud/org/privacy.ts, which mirrors the OAuth consent screen. A test on the extension
// side (src/test/cloud/org/privacy.test.ts) pins the source-of-truth copy and checks this file
// carries the same lines (NEVER_SENT, SENT_NAMES, SENT_NOTE, SENT_GROUPS, and whoSeesWhat below).
const NEVER_SENT = [
  'Prompts, completions, diffs and file contents',
  'File paths and branch names',
  'Remote URLs and hosts',
  'Commit messages and raw commit SHAs',
]
const SENT_NAMES = {
  label: 'Repo names',
  detail: 'Owner and name, such as “acme/billing-service”, so your team’s stats read by name. You choose whether to send them, and can turn it off any time.',
}
const SENT_NOTE = 'Everything else is a count, a label from a fixed list, a hash or a time, so nothing can carry your code or prompts.'
const SENT_GROUPS: Array<{ title: string; items: string[] }> = [
  {
    title: 'Counts and times',
    items: [
      '# of traces, turns and tool calls per tool',
      'Tokens and errors',
      'Files changed, one-shot edits, and lines added and removed',
      'When each trace started and how long it ran',
      'How much of that time a trace spent working, waiting for you to approve a step, or sitting idle (gaps over five minutes), as milliseconds',
      'Whether a trace’s record came through whole, as fixed codes with counts: log lines that couldn’t be read, steps that never finished, model calls without token counts',
    ],
  },
  {
    title: 'Labels from fixed lists',
    items: [
      'Model, agent and language names',
      'The outcome, and loop and error categories (never a message)',
      'Whether a trace came from OTEL or logs, and whether you or an agent started it',
    ],
  },
  {
    title: 'Hashed ids',
    items: [
      'Repository, branch, file and git-author ids, keyed by your repository’s first commit (a public repository’s can be guessed and matched)',
      'A conversation id, so the traces of one conversation group together',
      'Which instruction files (CLAUDE.md, AGENTS.md and the like) each repository has, with line counts, last-modified times and a hash that only shows whether they changed',
      'Which skills each trace was given and loaded (Claude Code), as hashed ids with counts and estimated tokens, never a skill’s name or text',
    ],
  },
  {
    title: 'About this machine',
    items: [
      'A random id for each TraceRoost on your machine (the editor extension and the standalone server each have one)',
      'Your machine’s hostname when you link it, and the TraceRoost version with every request',
    ],
  },
]

/** Same wording as src/cloud/org/privacy.ts's whoSeesWhat (and cloud's consent screen). */
function whoSeesWhat(perDeveloperVisibility: boolean, orgName: string): string {
  return perDeveloperVisibility
    ? `${orgName} has per-developer numbers turned on: an admin sees your individual figures. Other members, including a developer individually granted org visibility, see only what ${orgName}'s teammate-visibility settings allow. You will see a marker saying so.`
    : `Admins of ${orgName} see org totals only. Your individual numbers stay yours unless the whole org turns that on.`
}

export type OrgIndicator = 'unlinked' | 'reporting' | 'queued' | 'degraded'
export type OrgEnvironment = 'production' | 'stage' | 'test'
export type EnvironmentSource = 'env-url' | 'env-var' | 'selected' | 'default' | 'linked' | 'release'

/** The four flat per-MTok rates the cloud effective-rates endpoint knows how to serve — mirrors
 *  `src/pricing.ts`'s `ModelRates` minus the tiered/long-context fields it doesn't model. */
export interface CloudRate {
  inputPerMTok: number
  cacheReadPerMTok: number
  cacheWritePerMTok: number
  outputPerMTok: number
}

export interface TraceSendStats {
  last5Min: number
  lastHour: number
  allTime: number
}

export interface OrgStatus {
  linked: boolean
  clientVersion: string
  indicator: OrgIndicator
  endpoint?: string
  orgId?: string
  orgName?: string
  memberId?: string
  email?: string
  role?: 'admin' | 'developer'
  perDeveloperVisibility?: boolean
  linkedAt?: string
  queueDepth?: number
  lastRollupAt?: string | null
  degradedReason?: string
  environment: OrgEnvironment | 'custom'
  environmentSource: EnvironmentSource
  environmentEditable: boolean
  /** Org-provided rates (pricingSync.ts) currently overriding the local rate table, keyed by
   *  normalizeCostKey — empty on an unlinked install or before the first successful sync. */
  cloudRateOverrides: Record<string, CloudRate>
  traceSendStats?: TraceSendStats
  /** True only while a drain is actually in flight — the state dot blinks for this, not for
   *  `indicator === 'reporting'` on its own (a fully-synced, idle state is a solid dot). */
  sending: boolean
  /** Something to act on (src/cloud/org/status.ts): `relink` once the credential was rejected for
   *  good and the machine unlinked itself; `upgrade` while the cloud refuses this version. */
  notice?: { kind: 'relink' | 'upgrade' | 'ceiling'; message: string }
  /** The org's own "who sees what about you" paragraph, when the cloud sent one. */
  teammateVisibilitySummary?: string
  /** This member's "send repo names?" answer; `unasked` shows the one-time question, absent means
   *  the cloud has no such setting. */
  repoNamesConsent?: 'granted' | 'declined' | 'unasked'
  /** False when an admin turned repo names off for the whole org; absent from an older cloud. */
  repoNamesAllowed?: boolean
}

/** `orgName` is never unset once linked — it falls back to the raw `orgId` at link time if the
 *  roster fetch failed (see `refreshOrgNameIfStale`, which self-heals this in the background).
 *  Until that succeeds, show a friendly placeholder instead of a 36-character UUID. */
export function displayOrgName(st: Pick<OrgStatus, 'orgName' | 'orgId'>): string {
  return st.orgName && st.orgName !== st.orgId ? st.orgName : 'your org'
}

const ENVIRONMENT_LABEL: Record<OrgEnvironment | 'custom', string> = {
  production: 'Production',
  stage: 'Stage',
  test: 'Test',
  custom: 'Custom',
}

function environmentSourceNote(source: EnvironmentSource): string {
  switch (source) {
    case 'env-url': return 'set by TRACEROOST_ORG_URL'
    case 'env-var': return 'set by TRACEROOST_ORG_ENV (.env or shell)'
    case 'selected': return 'chosen below'
    case 'default': return 'default'
    case 'linked': return 'from this machine’s link'
    case 'release': return 'fixed in this build'
  }
}

export const orgOpen = signal(false)
export const orgStatus = signal<OrgStatus | null>(null)
export const orgPayloadPreview = signal<Array<{ text: string; sessionLabel: string }> | null>(null)
export const orgBusy = signal<null | 'link' | 'leave'>(null)
export const orgReconcileResult = signal<{ queued: number; error?: string } | null>(null)
export const orgReconcileBusy = signal(false)
/** Populated while a reconcile is running, from `orgReconcileProgress` messages — lets the
 *  button show real progress instead of a static "Checking…" on installs with enough local
 *  history for this to take a while (see `reconcileLocalSessions` in panelController.ts). */
export const orgReconcileProgress = signal<{ done: number; total: number } | null>(null)
/** Mirrors `orgReconcileBusy` for the payload-preview button — lifted out of the component so
 *  an `orgError` reply (panelController threw before it could post a `orgPayloadPreview`) can
 *  clear it from the central message dispatcher in App.tsx, the same way it clears the others. */
export const orgPayloadBusy = signal(false)
/** The authorize URL the host is opening (`orgLinkUrl`) — shown as a fallback link in case no
 *  browser opened (remote/SSH windows). Cleared when the link attempt finishes. */
export const orgLinkUrl = signal<string | null>(null)
/** Device-code prompt (`orgDevicePrompt`) while a device-flow link waits for approval. `blocked`:
 *  approved but held back (the org has no machine slot left) — still waiting on the same code. */
export const orgDevicePrompt = signal<{ userCode: string; verificationUri: string; verificationUriComplete?: string; blocked?: string } | null>(null)
/** Why the last link/leave failed (`orgActionResult` with `ok: false`); null after a success. */
export const orgActionError = signal<string | null>(null)
/** The repo-names choice being saved (`orgRepoNames`), and why the last save failed, if it did. */
export const orgRepoNamesBusy = signal(false)
export const orgRepoNamesError = signal<string | null>(null)

const DOT_COLOR: Record<OrgIndicator, string> = {
  unlinked: 'var(--muted)',
  reporting: '#56D364',
  queued: '#f6a623',
  degraded: '#f14c4c',
}

const INDICATOR_LABEL: Record<OrgIndicator, string> = {
  unlinked: 'not linked',
  reporting: 'synced',
  queued: 'queued',
  degraded: 'paused',
}

export function requestOrgStatus(): void {
  vscode?.postMessage({ type: 'getOrgStatus' })
}

/** Applies one host → webview `org*` message to the panel's signals. Returns false for anything
 *  that isn't an Org panel message, so App.tsx's message handler can carry on with its own cases —
 *  the org cases live here, beside the signals they drive, so the core edition's stub
 *  (media/src/orgPanel.core.tsx) can drop them along with the rest of the panel. */
export function handleOrgPanelMessage(msg: { type: string }): boolean {
  if (msg.type === 'orgStatus') {
    orgStatus.value = (msg as unknown as { status: typeof orgStatus.value }).status
    orgBusy.value = null
  } else if (msg.type === 'orgPayloadPreview') {
    orgPayloadBusy.value = false
    orgPayloadPreview.value = (msg as unknown as { previews: typeof orgPayloadPreview.value }).previews
  } else if (msg.type === 'orgLinkUrl') {
    orgLinkUrl.value = (msg as unknown as { url?: string }).url ?? null
  } else if (msg.type === 'orgDevicePrompt') {
    const p = msg as unknown as { userCode?: string; verificationUri?: string; verificationUriComplete?: string; blocked?: string }
    orgDevicePrompt.value = p.userCode && p.verificationUri
      ? { userCode: p.userCode, verificationUri: p.verificationUri, verificationUriComplete: p.verificationUriComplete, ...(p.blocked ? { blocked: p.blocked } : {}) }
      : null
  } else if (msg.type === 'orgActionResult' && (msg as { action?: string }).action === 'repoNames') {
    const r = msg as unknown as { ok?: boolean; error?: string }
    orgRepoNamesBusy.value = false
    orgRepoNamesError.value = r.ok === false ? (r.error || 'unknown error') : null
    requestOrgStatus()
  } else if (msg.type === 'orgActionResult') {
    const r = msg as unknown as { ok?: boolean; error?: string }
    orgBusy.value = null
    orgLinkUrl.value = null
    orgDevicePrompt.value = null
    orgActionError.value = r.ok === false ? (r.error || 'unknown error') : null
    requestOrgStatus()
  } else if (msg.type === 'orgReconcileProgress') {
    const p = msg as unknown as { done: number; total: number }
    orgReconcileProgress.value = { done: p.done, total: p.total }
  } else if (msg.type === 'orgReconcileResult') {
    orgReconcileBusy.value = false
    orgReconcileProgress.value = null
    const r = msg as unknown as { queued: number; error?: string }
    orgReconcileResult.value = { queued: r.queued, error: r.error }
  } else if (msg.type === 'orgError') {
    // Safety net for a handler that threw before it could post its normal reply — clears
    // every org busy/loading state so a backend bug shows as a stalled action, not a
    // permanently stuck "Checking…"/"Building…" button. See panelController.ts.
    orgBusy.value = null
    orgReconcileBusy.value = false
    orgReconcileProgress.value = null
    orgPayloadBusy.value = false
    orgRepoNamesBusy.value = false
  } else {
    return false
  }
  return true
}

function IconCloud() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    </svg>
  )
}

export function OrgButton() {
  const st = orgStatus.value
  const indicator: OrgIndicator = st?.notice ? 'degraded' : (st?.indicator ?? 'unlinked')
  const sending = st?.sending ?? false
  const active = orgOpen.value
  return (
    <div style="position:relative;display:flex;align-items:center">
      <button
        class={'icon-btn' + (active ? ' active' : '')}
        title={`TraceRoost Cloud: ${indicator === 'reporting' && sending ? 'sending' : INDICATOR_LABEL[indicator]}`}
        aria-label="TraceRoost Cloud org"
        aria-expanded={active}
        onClick={() => { orgOpen.value = !orgOpen.value; if (orgOpen.value) requestOrgStatus() }}
      ><IconCloud /></button>
      <span style={`position:absolute;top:3px;right:2px;width:7px;height:7px;border-radius:50%;background:${DOT_COLOR[indicator]};box-shadow:0 0 0 1.5px var(--vscode-editor-background)${sending ? ';animation:tr-pulse 1.4s ease-in-out infinite' : ''}`} />
    </div>
  )
}

const NOTICE_TITLE: Record<NonNullable<OrgStatus['notice']>['kind'], string> = {
  relink: 'TraceRoost Cloud sign-in expired. Re-link this machine',
  upgrade: 'Update TraceRoost to keep sending to TraceRoost Cloud',
  ceiling: 'TraceRoost Cloud daily limit reached',
}

/** The top-bar notice for something the developer has to act on — shown on every tab, not only
 *  inside the Org panel, because the standalone dashboard has no other way to say it (no toast).
 *  Clears itself once the status no longer carries a notice (a re-link, an update). */
export function OrgNoticeBanner() {
  const notice = orgStatus.value?.notice
  if (!notice) return null
  return (
    <div class="collector-conflict-banner" role="alert">
      <span class="collector-conflict-banner-icon" aria-hidden="true"><IconWarning size={14} /></span>
      <div style="flex:1">
        <strong>{NOTICE_TITLE[notice.kind]}</strong>
        <div style="margin-top:2px">{notice.message}</div>
      </div>
      {notice.kind === 'relink' && (
        <button
          onClick={() => { orgOpen.value = true; requestOrgStatus() }}
          style="font-size:12px;padding:4px 12px;border:none;border-radius:4px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer;font-weight:600;align-self:center"
        >Re-link</button>
      )}
    </div>
  )
}

function Section({ title, children }: { title?: string; children: preact.ComponentChildren }) {
  return (
    <div style="padding:12px 14px;border-bottom:1px solid var(--border)">
      {title && <div style="font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:6px">{title}</div>}
      {children}
    </div>
  )
}

function Dot({ indicator, sending }: { indicator: OrgIndicator; sending?: boolean }) {
  return <span style={`display:inline-block;width:7px;height:7px;border-radius:50%;background:${DOT_COLOR[indicator]};margin-right:6px;flex-shrink:0${sending ? ';animation:tr-pulse 1.4s ease-in-out infinite' : ''}`} />
}

/** On-demand answer to "did everything actually make it?" — queues anything not yet confirmed
 *  delivered (cheap: the delivery ledger means an already-sent session costs one file read, not
 *  a resend) and reports back how many were missing. Complements the automatic reconciliation
 *  that already runs at link time and on every restart's log rediscovery — this is for checking
 *  right now, without waiting for either. */
function ReconcileButton({ queueDepth }: { queueDepth: number }) {
  const busy = orgReconcileBusy.value
  const progress = orgReconcileProgress.value
  const result = orgReconcileResult.value
  const label = busy
    ? (progress && progress.total > 0 ? `Checking… (${progress.done}/${progress.total})` : 'Checking…')
    : 'Check for unsent traces'
  return (
    <div style="margin-top:8px">
      <button
        disabled={busy}
        onClick={() => {
          orgReconcileBusy.value = true
          orgReconcileProgress.value = null
          orgReconcileResult.value = null
          vscode?.postMessage({ type: 'orgReconcile' })
        }}
        style="font-size:11px;padding:4px 10px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer"
      >{label}</button>
      {result && (
        <span style={`font-size:11px;margin-left:8px;color:${result.error ? 'var(--vscode-errorForeground, #f14c4c)' : 'var(--muted)'}`}>
          {result.error
            ? `Couldn't finish: ${result.error}`
            : result.queued > 0 ? `Found ${result.queued} not yet sent; queued now.`
            // This button only looks for local sessions never yet enqueued at all — a nonzero
            // queueDepth here means some are already queued but haven't been *sent*, not that
            // everything made it. Clicking still nudges the scheduler to retry them now (see
            // reconcileLocalSessions), but a persistently failing item (see the Status row above)
            // needs its own send fixed, not another click here.
            : queueDepth > 0 ? `No new traces found. ${queueDepth} already-queued trace(s) will retry shortly.`
            : 'Everything is already sent.'}
        </span>
      )}
    </div>
  )
}

function PayloadPreview() {
  const previews = orgPayloadPreview.value
  const busy = orgPayloadBusy.value
  return (
    <div style="margin-top:8px">
      <button
        disabled={busy}
        onClick={() => { orgPayloadBusy.value = true; orgPayloadPreview.value = null; vscode?.postMessage({ type: 'orgExplainPayload' }) }}
        style="font-size:11px;padding:4px 10px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer"
      >{busy ? 'Building…' : 'Show example payload'}</button>
      {busy && !previews && <div style="font-size:11px;color:var(--muted);margin-top:6px">Building it from your most recent traces…</div>}
      {previews && previews.length > 0 && (
        <pre style="margin-top:8px;font-size:var(--fs-xs);line-height:1.45;background:var(--vscode-editorWidget-background);border:1px solid var(--border);border-radius:4px;padding:8px;overflow:auto;max-height:280px;white-space:pre">{previews.map(preview => preview.text).join('\n\n')}</pre>
      )}
    </div>
  )
}

/** The two lists, as every surface shows them: what it never sends first and a little larger,
 *  then what it sends, led by repo names, the "everything else" line (with the privacy help one
 *  click away) and the rest in four short groups. */
function SentNeverSent({ sentTitle = 'What it sends', namesOff }: { sentTitle?: string; namesOff?: string }) {
  return (
    <div style="font-size:12px;line-height:1.5">
      <div style="font-weight:600;color:var(--fg);margin-bottom:4px">What it never sends</div>
      <ul style="margin:0;padding:0;list-style:none;color:var(--fg)">
        {NEVER_SENT.map(s => (
          <li key={s} style="display:flex;gap:6px"><span aria-hidden="true" style="color:var(--vscode-errorForeground, #f14c4c);font-weight:700">×</span><span>{s}</span></li>
        ))}
      </ul>
      <div style="font-weight:600;color:var(--fg);margin:12px 0 4px;padding-top:10px;border-top:1px solid var(--border)">{sentTitle}</div>
      <div style={`display:flex;gap:6px;color:var(--fg)${namesOff ? ';opacity:.6' : ''}`}>
        <span aria-hidden="true" style={`font-weight:700;color:${namesOff ? 'var(--muted)' : '#56D364'}`}>{namesOff ? '–' : '✓'}</span>
        <span><strong>{SENT_NAMES.label}.</strong> <span style="color:var(--muted)">{SENT_NAMES.detail}</span>{namesOff && <strong style="color:var(--fg)"> {namesOff}</strong>}</span>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:6px">
        {SENT_NOTE}{' '}
        <button type="button" class="link-btn" onClick={() => goToHelp('help-privacy')} style="font-size:11px">How your data stays private</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin-top:8px;font-size:11px">
        {SENT_GROUPS.map(g => (
          <div key={g.title}>
            <div style="font-weight:600;color:var(--fg)">{g.title}</div>
            <ul style="margin:2px 0 0;padding-left:14px;color:var(--muted);line-height:1.45">{g.items.map(i => <li key={i}>{i}</li>)}</ul>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The member's repo-names choice. Linked before the cloud took repo names (`unasked`): one
 *  question at the top of the panel, nothing sent until it's answered. Answered: a line in "What
 *  is being sent" with the switch. Absent (an older cloud): nothing at all. */
function RepoNamesAsk() {
  const busy = orgRepoNamesBusy.value
  const send = (consent: 'granted' | 'declined') => {
    orgRepoNamesBusy.value = true
    orgRepoNamesError.value = null
    vscode?.postMessage({ type: 'orgRepoNames', consent })
  }
  return (
    <Section title="New: repo names">
      <div style="font-size:12px;color:var(--fg);line-height:1.5">
        TraceRoost can now send each repository’s <strong>name</strong> (its owner and name, such as
        “acme/billing-service”, never its URL, host or files), so your team’s stats read by name
        instead of a two-word code.
        Nothing is sent until you choose, and you can change it any time.
      </div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button
          disabled={busy}
          onClick={() => send('granted')}
          style="font-size:12px;padding:5px 12px;border:none;border-radius:4px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer;font-weight:600"
        >{busy ? 'Saving…' : 'Send repo names'}</button>
        <button
          disabled={busy}
          onClick={() => send('declined')}
          style="font-size:12px;padding:5px 12px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer"
        >Keep them off</button>
      </div>
      {orgRepoNamesError.value && (
        <div style="font-size:11px;color:var(--vscode-errorForeground, #f14c4c);margin-top:6px">Couldn’t save: {orgRepoNamesError.value}</div>
      )}
    </Section>
  )
}

/** In "What is being sent", the repo-names line says when this machine isn't sending them. */
function repoNamesOffLabel(st: OrgStatus): string | undefined {
  if (st.repoNamesAllowed === false) return '(Off for your org.)'
  if (st.repoNamesConsent === 'granted') return undefined
  if (st.repoNamesConsent === 'unasked') return '(Not sent until you choose.)'
  return '(Off: not sent from this machine.)'
}

function RepoNamesSwitch({ consent }: { consent: 'granted' | 'declined' }) {
  const busy = orgRepoNamesBusy.value
  const next = consent === 'granted' ? 'declined' : 'granted'
  return (
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;margin:0 0 10px;padding:6px 8px;border:1px solid var(--border);border-radius:4px">
      <span style="color:var(--fg)">Repo names: <strong>{consent === 'granted' ? 'sent' : 'not sent'}</strong></span>
      <button
        disabled={busy}
        onClick={() => { orgRepoNamesBusy.value = true; orgRepoNamesError.value = null; vscode?.postMessage({ type: 'orgRepoNames', consent: next }) }}
        style="font-size:11px;padding:3px 8px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer"
      >{busy ? 'Saving…' : consent === 'granted' ? 'Stop sending' : 'Send repo names'}</button>
      {orgRepoNamesError.value && (
        <span style="color:var(--vscode-errorForeground, #f14c4c)">Couldn’t save: {orgRepoNamesError.value}</span>
      )}
    </div>
  )
}

const ENVIRONMENTS: OrgEnvironment[] = ['production', 'stage', 'test']

function EnvironmentPicker({ st }: { st: OrgStatus }) {
  // Production is what a release build talks to and the only thing most people will ever see; a
  // fixed "Environment: Production" line is noise there. The picker earns its place when there is
  // a choice to make (a development build) or when this machine points somewhere non-standard.
  if (!st.environmentEditable && st.environment === 'production') return null
  return (
    <div style="margin-top:10px">
      <div style="display:flex;justify-content:space-between;align-items:baseline">
        <span style="font-size:var(--fs-xs);color:var(--muted)">Environment</span>
        <span style="font-size:var(--fs-xs);color:var(--muted)">{environmentSourceNote(st.environmentSource)}</span>
      </div>
      {st.environmentEditable ? (
        <div style="display:flex;gap:4px;margin-top:4px">
          {ENVIRONMENTS.map((env) => (
            <button
              key={env}
              onClick={() => vscode?.postMessage({ type: 'orgSetEnvironment', environment: env })}
              style={`flex:1;font-size:11px;padding:4px 0;border:1px solid var(--border);border-radius:4px;cursor:pointer;background:${st.environment === env ? 'var(--vscode-button-background)' : 'transparent'};color:${st.environment === env ? 'var(--vscode-button-foreground)' : 'var(--fg)'}`}
            >{ENVIRONMENT_LABEL[env]}</button>
          ))}
        </div>
      ) : (
        <div style="font-size:12px;color:var(--fg);margin-top:4px">{ENVIRONMENT_LABEL[st.environment]}</div>
      )}
    </div>
  )
}

function UnlinkedBody({ st }: { st: OrgStatus }) {
  const busy = orgBusy.value
  return (
    <>
      {st.notice && (
        <Section>
          <div style="font-size:12px;color:var(--vscode-errorForeground, #f14c4c);line-height:1.5">{st.notice.message}</div>
        </Section>
      )}
      <Section title="This machine">
        <div style="font-size:12px;color:var(--fg);line-height:1.5">
          TraceRoost is working exactly as it does now. <strong>Nothing is being sent anywhere.</strong> There is
          no account, no telemetry and no network connection to any service.
        </div>
        <EnvironmentPicker st={st} />
      </Section>
      <Section title="Link">
        <button
          disabled={busy !== null}
          onClick={() => { orgBusy.value = 'link'; orgActionError.value = null; vscode?.postMessage({ type: 'orgLink' }) }}
          style="font-size:12px;padding:6px 14px;border:none;border-radius:4px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer;font-weight:600"
        >{busy === 'link' && !orgDevicePrompt.value ? 'Opening your browser…' : 'Link this machine'}</button>
        <button
          disabled={busy !== null}
          onClick={() => { orgBusy.value = 'link'; orgActionError.value = null; vscode?.postMessage({ type: 'orgLinkDevice' }) }}
          style="font-size:12px;padding:6px 10px;margin-left:8px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer"
        >Use a device code</button>
        <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:6px">Opens your browser once. Remote or headless window? Use a device code and approve it from any browser.</div>
        {orgLinkUrl.value && busy === 'link' && !orgDevicePrompt.value && (
          <div style="font-size:11px;color:var(--muted);margin-top:8px;word-break:break-all">
            Browser didn't open? <a href={orgLinkUrl.value} style="color:var(--vscode-textLink-foreground,#4fc3f7)">Open the link page</a>
          </div>
        )}
        {orgDevicePrompt.value && (
          <div style="font-size:12px;color:var(--fg);margin-top:8px;line-height:1.6">
            Go to <a href={orgDevicePrompt.value.verificationUriComplete ?? orgDevicePrompt.value.verificationUri} style="color:var(--vscode-textLink-foreground,#4fc3f7)">{orgDevicePrompt.value.verificationUri}</a> and enter
            {' '}<code style="font-size:13px;font-weight:700;letter-spacing:1px">{orgDevicePrompt.value.userCode}</code>. Waiting for approval…
            {orgDevicePrompt.value.blocked && (
              <div style="font-size:11px;color:var(--vscode-editorWarning-foreground, #f6a623);margin-top:6px">
                {orgDevicePrompt.value.blocked} Still waiting. This same code links as soon as the org has a free machine slot.
              </div>
            )}
          </div>
        )}
        {orgActionError.value && (
          <div style="font-size:11px;color:var(--vscode-errorForeground, #f14c4c);margin-top:8px">Link failed: {orgActionError.value}</div>
        )}
        {st.endpoint && (
          // The environment the picker above resolves to (stage by default in a development build).
          <div style="margin-top:10px">
            <a
              href={st.endpoint}
              target="_blank"
              rel="noreferrer"
              title={st.endpoint}
              style="display:inline-block;font-size:11px;padding:4px 10px;border:1px solid var(--border);border-radius:4px;color:var(--fg);text-decoration:none"
            >Open TraceRoost Cloud →</a>
          </div>
        )}
      </Section>
      <Section title="Why link">
        <ul style="margin:0;padding-left:14px;color:var(--muted);font-size:11px;line-height:1.6">
          <li>Gives your org's admins cost &amp; activity figures across the team, without exposing anyone's code</li>
          <li>An admin sees your individual figures; other members see only what your org's teammate-visibility settings allow</li>
          <li>Opt-in and off by default; nothing is sent until you link</li>
          <li>Reversible any time: unlinking deletes the local credential and stops sending immediately, even offline</li>
          <li>Works offline: traces queue locally and send automatically once you're back</li>
        </ul>
      </Section>
      <Section title="Data privacy">
        <SentNeverSent sentTitle="What it would send" />
        <PayloadPreview />
      </Section>
    </>
  )
}

function LinkedBody({ st }: { st: OrgStatus }) {
  const busy = orgBusy.value
  return (
    <>
      {/* No title, and no repeated team name — the panel's sticky header above already shows it. */}
      <Section>
        <button
          onClick={() => vscode?.postMessage({ type: 'orgOpenView' })}
          title={st.endpoint}
          style="font-size:11px;padding:4px 10px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--fg);cursor:pointer;margin-bottom:8px"
        >Open Team View →</button>
        {/* Who sees what about you is the role's tooltip, not a paragraph — the panel is long enough. */}
        <div style="font-size:11px;color:var(--muted)">You are <strong
          title={st.teammateVisibilitySummary ?? whoSeesWhat(!!st.perDeveloperVisibility, displayOrgName(st))}
          style="cursor:help;text-decoration:underline dotted;text-underline-offset:2px"
        >{st.role === 'admin' ? 'an admin' : 'a developer'}</strong> · {st.email ?? `member ${short(st.memberId)}`}</div>
      </Section>
      {st.repoNamesConsent === 'unasked' && st.repoNamesAllowed !== false && <RepoNamesAsk />}
      <Section title="Status">
        <div style="display:flex;align-items:center;font-size:11px;padding:2px 0">
          <Dot indicator={st.indicator} sending={st.sending} />
          <span style="color:var(--fg)">
            {st.indicator === 'reporting'
              ? (st.sending ? 'Sending: hashed traces going to cloud'
                // "Synced" would be a claim about sends that have not happened yet (a fresh link, or a
                // machine whose builds fail before anything is queued — forwardState.ts recordBuildFailure).
                : st.lastRollupAt ? 'Synced: hashed traces sent to cloud' : 'Linked: no traces sent yet')
              : st.indicator === 'queued' ? `Queued: ${st.queueDepth ?? 0} hashed trace(s) waiting to sync`
              : `Paused: ${st.degradedReason ?? 'last send failed'}`}
          </span>
        </div>
        <Row k="Last trace" v={st.lastRollupAt ? new Date(st.lastRollupAt).toLocaleString() : 'none yet'} />
        {/* Only when it is not production — same reasoning as EnvironmentPicker: the row is a
            warning that this machine talks to stage/test/a custom endpoint, not a fact to repeat. */}
        {st.environment !== 'production' && <Row k="Environment" v={ENVIRONMENT_LABEL[st.environment]} />}
        <Row k="Endpoint" v={st.endpoint ?? ''} />
        <Row k="TraceRoost version" v={`v${st.clientVersion}`} />
        <Row k="Linked" v={st.linkedAt ? new Date(st.linkedAt).toLocaleDateString() : ''} />
        {st.traceSendStats && <TransportStats stats={st.traceSendStats} />}
        <ReconcileButton queueDepth={st.queueDepth ?? 0} />
      </Section>
      <Section title="What is being sent">
        {st.repoNamesAllowed === false ? (
          <div style="font-size:11px;margin:0 0 10px;padding:6px 8px;border:1px solid var(--border);border-radius:4px;color:var(--fg)">
            Repo names: <strong>turned off for {displayOrgName(st)}</strong> <span style="color:var(--muted)">(an admin's setting; this machine sends none)</span>
          </div>
        ) : (st.repoNamesConsent === 'granted' || st.repoNamesConsent === 'declined') && <RepoNamesSwitch consent={st.repoNamesConsent} />}
        <SentNeverSent namesOff={repoNamesOffLabel(st)} />
        <PayloadPreview />
      </Section>
      <Section title="Unlink">
        <button
          disabled={busy !== null}
          onClick={() => { orgBusy.value = 'leave'; orgActionError.value = null; vscode?.postMessage({ type: 'orgLeave' }) }}
          style="font-size:12px;padding:6px 14px;border:1px solid var(--error);border-radius:4px;background:transparent;color:var(--error);cursor:pointer"
        >{busy === 'leave' ? 'Unlinking…' : 'Unlink this machine'}</button>
        {orgActionError.value && (
          <div style="font-size:11px;color:var(--vscode-errorForeground, #f14c4c);margin-top:8px">Unlink failed: {orgActionError.value}</div>
        )}
        <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:6px">Deletes the local credential and stops forwarding immediately, even offline. This only unlinks this machine; you stay a member of {displayOrgName(st)} until an admin removes you from the roster.</div>
      </Section>
    </>
  )
}

/** Transport transparency stats — how many hashed traces this machine has actually sent, over a
 *  few windows. Reads straight from this machine's own local SQLite DB (never the cloud), so it's
 *  as trustworthy an answer to "is it really only sending what it says?" as the payload preview
 *  above is. */
function TransportStats({ stats }: { stats: TraceSendStats }) {
  const cells: Array<{ label: string; value: number }> = [
    { label: 'Last 5 min', value: stats.last5Min },
    { label: 'Last hour', value: stats.lastHour },
    { label: 'All time', value: stats.allTime },
  ]
  return (
    <div style="margin-top:10px">
      <div style="font-size:11px;color:var(--muted)">Hashed traces sent</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--border);border:1px solid var(--border);border-radius:4px;overflow:hidden;margin-top:4px">
        {cells.map(c => (
          <div key={c.label} style="background:var(--vscode-editor-background);padding:8px 4px;text-align:center">
            <div style="font-size:16px;font-weight:600;color:var(--fg)">{c.value.toLocaleString()}</div>
            <div style="font-size:var(--fs-xs);color:var(--muted);text-transform:uppercase;letter-spacing:.4px;margin-top:2px">{c.label}</div>
          </div>
        ))}
      </div>
      <div style="font-size:var(--fs-xs);color:var(--muted);margin-top:4px">Counted locally, from this machine's own send log, never from the cloud.</div>
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div style="display:flex;justify-content:space-between;gap:10px;font-size:11px;padding:2px 0">
      <span style="color:var(--muted)">{k}</span>
      <span style="color:var(--fg);text-align:right;word-break:break-all">{v}</span>
    </div>
  )
}

function short(id?: string): string {
  return id ? id.slice(0, 8) : ''
}

export function OrgPanel() {
  const open = orgOpen.value
  const st = orgStatus.value

  const ref = useDialog<HTMLDivElement>(open, () => { orgOpen.value = false })
  useEffect(() => {
    if (open) requestOrgStatus()
  }, [open])

  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="org-panel-title" inert={!open} aria-hidden={!open} style={`visibility:${open ? 'visible' : 'hidden'};position:fixed;top:0;right:0;bottom:0;width:min(460px,100%);background:var(--vscode-editor-background);border-left:1px solid var(--border);z-index:200;overflow-y:auto;transition:transform 0.2s ease;transform:${open ? 'translateX(0)' : 'translateX(100%)'};box-shadow:-4px 0 20px rgba(0,0,0,0.4)`}>
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--vscode-editor-background);z-index:1">
        <h2 id="org-panel-title" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin:0">TraceRoost Cloud · {st?.linked ? displayOrgName(st) : 'Not linked'}</h2>
        <button onClick={() => orgOpen.value = false} style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:18px;padding:0 4px;line-height:1" title="Close (Esc)" aria-label="Close TraceRoost Cloud panel">×</button>
      </div>
      {!st && <div style="padding:16px;font-size:12px;color:var(--muted)">Checking this machine's status locally, no network…</div>}
      {st && !st.linked && <UnlinkedBody st={st} />}
      {st && st.linked && <LinkedBody st={st} />}
    </div>
  )
}
