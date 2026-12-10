/**
 * `traceroost org <link|status|verify|repo-names|leave>` — the CLI half of AL 01.
 *
 * Pure orchestration over `src/cloud/org/`. Prints the exact same never-sent / sent lists the Org
 * panel and the OAuth consent screen show, then runs the PKCE flow (or the `--device` fallback).
 * `repo-names` answers (or changes) the member's "send repository names?" choice.
 */

import { linkInteractive, linkViaDevice, leave, refreshOrgNameIfStale, setRepoNamesConsent } from '../../src/cloud/org/link'
import { queueRepoNameRefresh } from '../../src/cloud/org/reconcileUnsent'
import { loadAllSessions } from '../local/sessionLoader'
import { getOrgStatus } from '../../src/cloud/org/status'
import { getQueueStats } from '../../src/cloud/forward/currentQueueStats'
import { privacyListLines, whoSeesWhat, LEAVE_HINT } from '../../src/cloud/org/privacy'
import { loadCredentials } from '../../src/cloud/org/credentials'
import { orgEndpoint } from '../../src/cloud/org/config'
import { fetchInstallStats } from '../../src/cloud/org/oauthClient'
import { freshCredentials } from '../../src/cloud/org/tokenRefresh'
import { readServiceConfig } from '../../src/serviceConfig'
import { shouldAutoOpen } from '../openBrowser'

/** Which link flow `org link` runs. `--device` / `--browser` always win. Otherwise the browser
 *  (PKCE) flow only where a browser can actually open on this machine: it waits on a loopback
 *  callback here, so over SSH or on a display-less box it could only time out. Everywhere else —
 *  the same places `service install` won't open the dashboard (`shouldAutoOpen`) — use the device
 *  flow, whose code can be approved from any device. */
export function chooseLinkFlow(opts: {
  args: string[]
  env: NodeJS.ProcessEnv
  stdoutIsTty: boolean
  platform?: NodeJS.Platform
}): 'device' | 'browser' {
  if (opts.args.includes('--device')) return 'device'
  if (opts.args.includes('--browser')) return 'browser'
  return shouldAutoOpen(opts) ? 'browser' : 'device'
}

function printPromise(): void {
  console.log('')
  for (const line of privacyListLines()) console.log(line)
  console.log('\nRepo names: the approval page has a "Send repo names" box; clear it to send none.')
  console.log('Change it any time: traceroost org repo-names on|off')
  console.log('')
}

async function runLink(args: string[]): Promise<number> {
  if (loadCredentials()) {
    console.log('This machine is already linked. Run `traceroost org leave` first to re-link.')
    return 1
  }
  const flow = chooseLinkFlow({ args, env: process.env, stdoutIsTty: process.stdout.isTTY === true })
  const device = flow === 'device'
  console.log(`Linking this machine to TraceRoost Cloud at ${orgEndpoint()}.`)
  printPromise()
  console.log(LEAVE_HINT + '\n')

  try {
    if (device) {
      if (!args.includes('--device')) {
        console.log('No browser can be opened here, so this uses a code you can approve from any device.')
        console.log('(Pass --browser to open one on this machine anyway.)\n')
      }
      const result = await linkViaDevice({
        onPrompt: ({ userCode, verificationUri, verificationUriComplete }) => {
          console.log('To approve this machine, open:')
          console.log(`  ${verificationUriComplete ?? verificationUri}`)
          console.log(`and enter the code:  ${userCode}\n`)
          console.log('Waiting for approval…')
        },
        onBlocked: (message) => {
          console.log(`\n${message}`)
          console.log('Still waiting. This same code links as soon as the org has a free machine slot (upgrade, or unlink another machine). Press Ctrl+C to stop.')
        },
      })
      console.log(`\n✓ Linked to ${result.orgName} as ${result.role}.`)
      return 0
    }

    const result = await linkInteractive({
      onUrl: (url) => {
        console.log('Opening your browser to approve this machine. If it does not open, visit:')
        console.log(`  ${url}\n`)
      },
    })
    console.log(`\n✓ Linked to ${result.orgName} as ${result.role}.`)
    const after = getOrgStatus()
    console.log(after.teammateVisibilitySummary ?? whoSeesWhat(after.perDeveloperVisibility ?? false, result.orgName))
    return 0
  } catch (err) {
    console.error(`\n✗ Link failed: ${(err as Error).message}`)
    console.error('Nothing was changed. This machine is still working exactly as before, sending nothing.')
    return 1
  }
}

function runStatus(): number {
  const status = getOrgStatus(getQueueStats())
  if (!status.linked) {
    if (status.notice) console.log(`⚠ ${status.notice.message}`)
    console.log('Not linked. TraceRoost is working locally and sending nothing anywhere.')
    console.log('Run `traceroost org link` to join an org.')
    return 0
  }
  console.log(`Linked to ${status.orgName} (${status.orgId})`)
  console.log(`  Member:        ${status.email ?? status.memberId} (${status.role})`)
  console.log(`  Endpoint:      ${status.endpoint}`)
  console.log(`  Linked at:     ${status.linkedAt}`)
  console.log(`  Client:        v${status.clientVersion}`)
  console.log(`  Queue depth:   ${status.queueDepth ?? 0}`)
  console.log(`  Last trace:    ${status.lastRollupAt ?? 'none yet'}`)
  console.log(`  Per-developer visibility: ${status.perDeveloperVisibility ? 'on' : 'off'}`)
  if (status.repoNamesAllowed === false) console.log('  Repo names:    turned off for this org by an admin')
  else if (status.repoNamesConsent) console.log(`  Repo names:    ${REPO_NAMES_LABEL[status.repoNamesConsent]}`)
  if (status.degradedReason) console.log(`  ⚠ ${status.degradedReason}`)
  return 0
}

const REPO_NAMES_LABEL: Record<'granted' | 'declined' | 'unasked', string> = {
  granted: 'sent',
  declined: 'not sent',
  unasked: 'not sent until you choose (traceroost org repo-names on|off)',
}

/**
 * `traceroost org repo-names [on|off]`: shows or sets this member's "send repository names?"
 * answer. With no argument, re-reads it from the cloud and prints it (and the question, for a
 * member linked before repo names were sent). `on` also re-sends the newest trace of each local
 * repo with its name, so the org sees names now instead of after each repo's next trace; the
 * running TraceRoost picks those up from the shared queue.
 */
async function runRepoNames(args: string[]): Promise<number> {
  if (!loadCredentials()) {
    console.log('Not linked. Repo names are chosen when you link: traceroost org link')
    return 1
  }
  const arg = args[0]
  if (arg !== undefined && arg !== 'on' && arg !== 'off') {
    console.log('Usage: traceroost org repo-names [on|off]')
    return 1
  }
  if (arg === undefined) {
    await refreshOrgNameIfStale()
    const { repoNamesConsent: consent, repoNamesAllowed } = getOrgStatus()
    if (repoNamesAllowed === false) {
      console.log('Repo names: turned off for this org by an admin. This machine sends none.')
      return 0
    }
    if (!consent) {
      console.log('This TraceRoost Cloud does not take repo names yet. Nothing is sent.')
      return 0
    }
    console.log(`Repo names: ${REPO_NAMES_LABEL[consent]}`)
    if (consent === 'unasked') {
      console.log('\nTraceRoost can send each repository\'s name (its owner and name, such as "acme/billing-service",')
      console.log('never its URL, host or files), so your team\'s stats read by name instead of a two-word code.')
    }
    return 0
  }
  try {
    const stored = await setRepoNamesConsent(arg === 'on' ? 'granted' : 'declined')
    if (stored === 'granted' && getOrgStatus().repoNamesAllowed === false) {
      console.log('✓ Saved. Your org has repo names turned off, so nothing is sent until an admin turns them back on.')
    } else if (stored === 'granted') {
      const queued = await queueRepoNameRefresh(loadAllSessions())
      console.log('✓ Repo names: sent. Each repository\'s name goes with its traces from now on.')
      if (queued > 0) console.log(`  Queued the newest trace of ${queued} repo(s) again so their names show up now.`)
    } else {
      console.log('✓ Repo names: not sent. Names only your machines reported are removed from the org.')
    }
    return 0
  } catch (err) {
    console.error(`✗ Could not save: ${(err as Error).message}`)
    return 1
  }
}

/**
 * `traceroost org verify` — the one network call `status` deliberately never makes (see the
 * doc comment on getOrgStatus: local-only, by design), for the question status can't answer:
 * does the server actually have everything this machine sees locally.
 *
 * Reads the local count from the running standalone server's own /api/summary — the same total
 * the dashboard shows — via the port + auth token `readServiceConfig()` already persists, so
 * this needs no new local plumbing. If the server isn't running, that fetch fails and this says
 * so plainly rather than guessing at a count.
 *
 * A live mismatch isn't automatically a bug: a session still being actively written to hasn't
 * reached the server yet and correctly shouldn't have — see checkStaleOtelSessions in
 * standalone/server.ts for why an OTEL-only session needs a few idle minutes before it's
 * eligible at all. This prints the raw numbers and lets that ambiguity stay visible rather than
 * papering over it with a false "all good."
 */
async function runVerify(): Promise<number> {
  const creds = loadCredentials()
  if (!creds) {
    console.log('Not linked; nothing to verify. Run `traceroost org link` to join an org.')
    return 0
  }

  const service = readServiceConfig()
  let localCount: number | null = null
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    const res = await fetch(`http://127.0.0.1:${service.uiPort}/api/summary?token=${service.authToken}`, {
      signal: controller.signal,
    }).finally(() => clearTimeout(timer))
    if (res.ok) {
      const body = (await res.json()) as { sessions?: unknown[] }
      localCount = Array.isArray(body.sessions) ? body.sessions.length : null
    }
  } catch { /* server not running or unreachable — reported below */ }

  // A CLI run usually finds the access token long expired (it lives an hour) — refresh it first.
  const fresh = (await freshCredentials()) ?? creds
  const cloudStats = await fetchInstallStats(fresh.accessToken, fresh.endpoint)

  if (localCount === null) {
    console.log("Could not reach the local dashboard (is `traceroost` / the standalone server running?).")
    console.log('Nothing to compare against. Start it and run this again.')
    return 1
  }
  if (!cloudStats) {
    console.log('Could not reach the server to check the cloud-side count. Nothing to compare.')
    return 1
  }

  console.log(`Local traces (this machine, per the running dashboard): ${localCount}`)
  console.log(`Cloud traces (this machine, per ${creds.endpoint}):     ${cloudStats.sessions}`)
  console.log(`Last one cloud received: ${cloudStats.lastAt ?? 'none yet'}`)

  const gap = localCount - cloudStats.sessions
  if (gap <= 0) {
    console.log('\n✓ Cloud has everything this machine currently sees locally.')
    return 0
  }
  console.log(
    `\n${gap} trace${gap === 1 ? '' : 's'} local but not (yet) in cloud. If you were mid-session ` +
      'just now, that alone can explain a small gap: an in-progress trace has nothing to send ' +
      'until it ends, and a just-finished OTel-only one needs a few idle minutes before it\'s ' +
      'eligible. If the gap stays the same size a few minutes from now, run `traceroost org ' +
      'status` and check the queue depth and last-trace time for what\'s actually stuck.',
  )
  return 0
}

async function runLeave(): Promise<number> {
  const result = await leave()
  if (!result.wasLinked) {
    console.log('This machine was not linked. Nothing to do.')
    return 0
  }
  console.log('✓ Unlinked. The local credential is deleted and this machine has stopped forwarding.')
  if (!result.serverRevoked) {
    console.log('  (Could not reach the server to revoke the token. It will be revoked on its next contact, or a lead can revoke it from the roster.)')
  }
  return 0
}

export async function runOrgCli(args: string[]): Promise<number> {
  const sub = args[0]
  switch (sub) {
    case 'link':   return runLink(args.slice(1))
    case 'status': return runStatus()
    case 'verify': return runVerify()
    case 'repo-names': return runRepoNames(args.slice(1))
    case 'leave':  return runLeave()
    default:
      console.log('Usage: traceroost org <link [--device|--browser]|status|verify|repo-names [on|off]|leave>')
      console.log('  link    Join an org (opens a browser; over SSH or without a display it shows a')
      console.log('          code to approve from any device instead; force either with --device/--browser)')
      console.log('  status  Show this machine\'s Cloud state')
      console.log('  verify  Compare local trace count against what the server has')
      console.log('  repo-names [on|off]  Show or change whether your repo names are sent')
      console.log('  leave   Unlink this machine (local-first, works offline)')
      return sub ? 1 : 0
  }
}
