/**
 * The one list of agents TraceRoost reads: labels, where their data comes from, how well each is
 * tested and the last agent version a committed real capture verified. The standalone server's
 * startup line, the extension's, adapter health (health.ts), `traceroost doctor` and the README
 * support matrix all read it; a new agent starts here.
 */

import type { AdapterKey, SourceKind, SupportLevel } from './types'

export interface AgentAdapter {
  key: AdapterKey
  label: string
  /** LogReader agent keys that belong to this adapter (Copilot Chat has two file formats). */
  logKeys: readonly string[]
  /** Where its local data lives, for log lines and doctor output. */
  dataDir: string
  sources: readonly SourceKind[]
  support: SupportLevel
  /** The newest agent version a committed real capture (src/test/fixtures/agents/) verified, or
   *  null while no real capture is committed. Bumped by the break-fix runbook. */
  lastVerifiedVersion: string | null
}

export const ADAPTERS: readonly AgentAdapter[] = [
  { key: 'claude',         label: 'Claude Code',       logKeys: ['claude'],                                dataDir: '~/.claude/projects/',             sources: ['otlp', 'files'],   support: 'verified',       lastVerifiedVersion: '2.1.332' },
  { key: 'codex',          label: 'Codex',             logKeys: ['codex'],                                 dataDir: '~/.codex/{sessions,archived_sessions}/', sources: ['otlp', 'files'],   support: 'verified',       lastVerifiedVersion: '0.167.0' },
  { key: 'copilot',        label: 'Copilot CLI',       logKeys: ['copilot'],                               dataDir: '~/.copilot/session-state/',       sources: ['otlp', 'files'],   support: 'fixture-tested', lastVerifiedVersion: '1.0.115' },
  { key: 'copilot_vscode', label: 'Copilot (VS Code)', logKeys: ['copilot_vscode', 'copilot_vscode_json'], dataDir: '~/Library/…/workspaceStorage/',  sources: ['otlp', 'files'],   support: 'best-effort',    lastVerifiedVersion: null },
  { key: 'opencode',       label: 'OpenCode',          logKeys: ['opencode'],                              dataDir: '~/.local/share/opencode/',        sources: ['sqlite'],          support: 'fixture-tested', lastVerifiedVersion: null },
  { key: 'cursor',         label: 'Cursor CLI',        logKeys: ['cursor'],                                dataDir: '~/.cursor/projects/',             sources: ['files'],           support: 'fixture-tested', lastVerifiedVersion: null },
  // Best-effort: built from third-party reverse engineering and synthetic fixtures; no
  // real agy capture is committed. Bump lastVerifiedVersion only with a capture whose database
  // schema fingerprint is recorded (classify.ts antigravitySchemaVersion).
  { key: 'antigravity',    label: 'Antigravity',       logKeys: ['antigravity'],                           dataDir: '~/.gemini/antigravity-cli/',      sources: ['files', 'sqlite'], support: 'best-effort',    lastVerifiedVersion: null },
  // Best-effort, like Antigravity: built from each agent's source and synthetic fixtures; no real
  // capture is committed yet.
  { key: 'gemini',         label: 'Gemini CLI',        logKeys: ['gemini'],                                dataDir: '~/.gemini/tmp/',                  sources: ['files'],           support: 'best-effort',    lastVerifiedVersion: null },
  { key: 'cline',          label: 'Cline',             logKeys: ['cline'],                                 dataDir: '…/globalStorage/saoudrizwan.claude-dev/tasks/', sources: ['files'], support: 'best-effort', lastVerifiedVersion: null },
]

const BY_KEY = new Map<string, AgentAdapter>(ADAPTERS.map(a => [a.key, a]))
const BY_LOG_KEY = new Map<string, AgentAdapter>(ADAPTERS.flatMap(a => a.logKeys.map(k => [k, a] as const)))

export function adapterFor(key: string): AgentAdapter | undefined { return BY_KEY.get(key) }

/** The adapter a LogReader agent key belongs to. */
export function adapterForLogKey(logKey: string): AgentAdapter | undefined { return BY_LOG_KEY.get(logKey) }

/** Display name for a LogReader agent key ('copilot_vscode_json' → 'Copilot (VS Code)'). */
export function agentKeyLabel(logKey: string): string { return adapterForLogKey(logKey)?.label ?? logKey }

/** Where a LogReader agent key's files live. */
export function agentKeyDir(logKey: string): string { return adapterForLogKey(logKey)?.dataDir ?? logKey }

const SUPPORT_LABEL: Record<SupportLevel, string> = {
  'verified': 'Verified',
  'fixture-tested': 'Fixture-tested',
  'best-effort': 'Best effort',
}

const SOURCE_LABEL: Record<SourceKind, string> = { otlp: 'OTel', files: 'log files', sqlite: 'SQLite database' }

/** The README's support matrix (between its support-matrix markers), generated from ADAPTERS —
 *  adapters.classify.test.ts fails when the README's copy drifts. The "Last verified version"
 *  column appears only once some adapter has one: a column of "none yet" on the public listing
 *  read as an unbacked claim beside "Verified". */
export function supportMatrixMarkdown(adapters: readonly AgentAdapter[] = ADAPTERS): string {
  const withVersions = adapters.some(a => a.lastVerifiedVersion !== null)
  const row = (a: AgentAdapter) => {
    const cells = [a.label, a.sources.map(s => SOURCE_LABEL[s]).join(', '), SUPPORT_LABEL[a.support]]
    if (withVersions) cells.push(a.lastVerifiedVersion ?? 'none yet')
    return `| ${cells.join(' | ')} |`
  }
  return [
    withVersions ? '| Agent | Reads | Support level | Last verified version |' : '| Agent | Reads | Support level |',
    withVersions ? '|---|---|---|---|' : '|---|---|---|',
    ...adapters.map(row),
  ].join('\n')
}
