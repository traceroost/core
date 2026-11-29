/**
 * The full edition's `CliCloud` (standalone/cliCloud.ts). The core edition's build swaps this file
 * for `standalone/cliCloud.core.ts`; keep the two in step with the interface.
 */

import type { CliCloud } from '../cliCloud'
import { runOrgCli } from './org-cli'
import { runClusterCli } from './clusterCli'
import { parseExplainFlags, runExplainPayload } from './explainPayload'
import { recordAppliedAndEmit } from './adviseTelemetry'
import { resolveRepoHash } from '../../src/cloud/org/resolveRepoHash'
import { loadCredentials } from '../../src/cloud/org/credentials'

/** The org this machine's repo IDs are keyed by, from the local credential only (no request):
 *  its name and server, or null when unlinked. */
function repoHashScope(): { orgName: string; host: string } | null {
  const creds = loadCredentials()
  if (!creds) return null
  let host = creds.endpoint
  try { host = new URL(creds.endpoint).host } catch { /* keep the endpoint as written */ }
  return { orgName: creds.orgName && creds.orgName !== creds.orgId ? creds.orgName : 'your org', host }
}

export const cliBridge: CliCloud = {
  runOrgCli,
  runClusterCli,
  maybeRunExplainPayload: (args) => {
    const explain = parseExplainFlags(args)
    return explain ? runExplainPayload(explain) : null
  },
  resolveRepoHash,
  repoHashScope,
  afterAdviseApply: recordAppliedAndEmit,
}
