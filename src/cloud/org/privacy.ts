/**
 * The one description, in this repo, of what a linked machine sends and what it refuses to send.
 *
 * This list is the argument. It is rendered verbatim by the Org panel (AL 01), printed above
 * every `--explain-payload` run (AL 03), and must match — word for word — the OAuth consent
 * screen (`cloud` `src/lib/privacy.ts` `NEVER_SENT` / `SENT_NAMES` / `SENT_NOTE` / `SENT_GROUPS`)
 * and the invite email. Every surface shows NEVER_SENT first, then the repo names, the note and
 * the groups. A test
 * (`src/test/cloud/org/privacy.test.ts`) pins the wording so the three copies cannot drift; when
 * the `cloud` repo and this one are reconciled, that test becomes a cross-repo fixture check
 * (OPEN-QUESTIONS CC-1).
 *
 * Grounding: `cloud/docs/decisions/0003-what-we-can-and-cannot-see.md`.
 */

/** What never leaves the machine, shown first wherever the two lists appear together. There is
 *  no wire field that could hold it. */
export const NEVER_SENT: readonly string[] = [
  'Prompts, completions, diffs and file contents',
  'File paths and branch names',
  'Remote URLs and hosts',
  'Commit messages and raw commit SHAs',
]

/** The one plain name a linked machine sends, listed first under "What it sends": the
 *  repository's `owner/repo` name (`session.repo_name`, `src/repoName.ts`), only for a member who agreed to it
 *  (`OrgCredentials.repoNamesConsent`; the cloud re-checks before storing it). */
export const SENT_NAMES = {
  label: 'Repo names',
  detail: 'Owner and name, such as “acme/billing-service”, so your team’s stats read by name. You choose whether to send them, and can turn it off any time.',
} as const

/** The line under the repo names: everything after it is a count, a label, a hash or a time. */
export const SENT_NOTE = 'Everything else is a count, a label from a fixed list, a hash or a time, so nothing can carry your code or prompts.'

export interface SentGroup { readonly title: string; readonly items: readonly string[] }

/** The rest of what a linked machine sends, grouped. Every item is a count, an enum, a hash, or a
 *  time. Only what is actually sent today: cost is computed by the service from the token counts
 *  (never sent), and git commit / turnover records have wire shapes (`buildCommitRecords.ts`,
 *  schema) but no caller — add them back here, in both repos, in the same change that starts
 *  sending them. Mapping to the wire (`src/cloud/forward/schema.ts`): "errors" and "one-shot edits"
 *  are `errors` and `one_shot`; "files changed, lines added and removed" are the trace's own
 *  agent-authored edit counts (`src/editStats.ts`); "language names" are the fixed ids of
 *  `src/language.ts`; OTEL or logs is `data_source`, you or an agent is `initiator`; the git-author
 *  id is `member_author_hash` (`repoKey.ts` `authorHash`); the conversation id is
 *  `conversation_hash`; the instruction-file line is `instruction_files` (kind, hashed path,
 *  `content_hash`, `line_count`, `last_modified` — `buildInstructionTelemetry.ts`); the random id
 *  is `host_id` (`hostIdentity.ts`), also on trace manifests; the hostname is the link's `label`
 *  (`oauthClient.ts`), and the version is `client_version` there plus the
 *  `traceroost-client/<version>` User-Agent on every request (`sender.ts`, `traceManifest.ts`,
 *  `oauthClient.ts`). Must match cloud `src/lib/privacy.ts` word for word. */
export const SENT_GROUPS: readonly SentGroup[] = [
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

/** Every SENT line flat, repo names first: `--explain-payload`'s header and the tests. */
export const SENT: readonly string[] = [
  `${SENT_NAMES.label}: ${SENT_NAMES.detail}`,
  ...SENT_GROUPS.flatMap(g => g.items.map(i => `${g.title}: ${i}`)),
]

/** The two lists as indented plain-text lines, in display order, for the CLI (`traceroost org
 *  status`, `--explain-payload`). `prefix` starts every line (`'# '` in the payload dump). */
export function privacyListLines(prefix = ''): string[] {
  return [
    `${prefix}What it never sends:`,
    ...NEVER_SENT.map(s => `${prefix}  x ${s}`),
    `${prefix}What it sends:`,
    `${prefix}  + ${SENT_NAMES.label}: ${SENT_NAMES.detail}`,
    `${prefix}    ${SENT_NOTE}`,
    ...SENT_GROUPS.flatMap(g => [`${prefix}  ${g.title}:`, ...g.items.map(i => `${prefix}    - ${i}`)]),
  ]
}

/** Rendered wherever the panel or CLI needs to name who sees the data. Word for word the OAuth
 *  consent screen's "Who sees what" line (`cloud` `src/lib/privacy.ts` `whoSeesWhat`). */
export function whoSeesWhat(perDeveloperVisibility: boolean, orgName: string): string {
  return perDeveloperVisibility
    ? `${orgName} has per-developer numbers turned on: an admin sees your individual figures. Other members, including a developer individually granted org visibility, see only what ${orgName}'s teammate-visibility settings allow. You will see a marker saying so.`
    : `Admins of ${orgName} see org totals only. Your individual numbers stay yours unless the whole org turns that on.`
}

export const LEAVE_HINT = 'Unlink anytime, and instantly, with `traceroost org leave` or the Unlink button.'
