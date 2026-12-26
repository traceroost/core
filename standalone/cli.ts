#!/usr/bin/env node
// TraceRoost standalone server — run with: npx traceroost@latest  |  bunx traceroost@latest  |  node standalone/cli.js
// (use the @latest tag — a bare `npx traceroost` re-runs npx's cached copy without checking npm for a newer release)
// Or installed with Homebrew: brew install traceroost/tap/traceroost, then `traceroost`
// `traceroost service <install|uninstall|start|stop|restart|status|logs|update>` manages running this
// as an OS-native background service instead — see standalone/service/index.ts.
// `traceroost agents <setup|remove>` sets the coding agents up for TraceRoost, or takes out exactly
// what that added — see standalone/agentsCli.ts.
// `traceroost doctor [--report <agent> [--open]]` checks that TraceRoost recognizes what each agent
// writes on this machine — see standalone/doctorCli.ts.
// `traceroost org <link|status|verify|leave> [--device|--browser]` links this machine to an org (Cloud, AL 01) —
// full edition only; the core edition prints "not available" and exits 1 (see cliCloud.ts).
// `traceroost find <repo hash | trace/session id>` resolves a cloud dashboard hash-handoff
// locally (traces-table.tsx's HashHandoff) and prints what it finds, ending with a `vscode://`
// deep link into the interactive view — doesn't start the server. `traceroost trace --id <id>`
// and `traceroost patterns --repo <hash|name>` run either half of `find` directly.
// Any other bare word is an unknown subcommand, and any other flag an unknown option: print usage
// and exit non-zero rather than silently starting the server (which also auto-configures agents).
// `help`/`--help`/`-h` prints the usage, `--version`/`-v` the version. Only no arguments at all,
// or only the bare run's own flags (`--ui-port`, `--otlp-port`, `--mcp-port`, `--data-dir`,
// `--no-open`), starts the server (see cliArgs.ts).

import { parseServerFlags, topLevelAction, usageText } from './cliArgs'

// package.json's engines says >=22, but npx and npm only warn (EBADENGINE) and run anyway — so an
// older Node gets a plain message here instead of whatever breaks first.
const NODE_MAJOR = Number(process.versions.node.split('.')[0])
if (NODE_MAJOR < 22) {
  console.error(
    `TraceRoost needs Node.js 22 or newer; this is Node ${process.version}. ` +
      'Install a current LTS from https://nodejs.org (or use Homebrew: brew install traceroost/tap/traceroost).',
  )
  process.exit(1)
}

// TraceRoost Cloud (org link + upload) subcommands and the cloud step of local ones come only
// through this seam — see cliCloud.ts. The core edition's build swaps in inert stubs. Loaded
// lazily, like every subcommand, so plain `traceroost` doesn't initialize the cloud CLI modules.
const loadCloud = async () => (await import('./cliCloud.js')).cliCloud

// A literal `process.env.TRACEROOST_EDITION` check (esbuild.js defines it), so the core build's
// usage text doesn't advertise commands it can't run.
const CLOUD = process.env.TRACEROOST_EDITION !== 'core'
const USAGE = usageText(CLOUD)

async function main() {
  const args = process.argv.slice(2)
  const action = topLevelAction(args)
  if (action === 'help') {
    console.log(USAGE)
    return
  }
  if (action === 'version') {
    const { readPackageManifest } = await import('../src/serviceConfig.js')
    console.log(readPackageManifest(__dirname).version ?? 'unknown')
    return
  }
  if (args[0] === 'service') {
    const { runServiceCli } = await import('./service/index.js')
    process.exitCode = await runServiceCli(args.slice(1))
    return
  }
  if (args[0] === 'agents') {
    const { runAgentsCli } = await import('./agentsCli.js')
    process.exitCode = await runAgentsCli(args.slice(1))
    return
  }
  if (args[0] === 'guard') {
    const { runGuardCli } = await import('./guardCli.js')
    process.exitCode = await runGuardCli(args.slice(1))
    return
  }
  if (args[0] === 'doctor') {
    const { runDoctorCli } = await import('./doctorCli.js')
    process.exitCode = await runDoctorCli(args.slice(1))
    return
  }
  if (args[0] === 'org') {
    process.exitCode = await (await loadCloud()).runOrgCli(args.slice(1))
    return
  }
  // Local analysis (free, standalone/local/) — the one cloud step some of them have (resolving a
  // cloud repo_hash, recording an applied suggestion for org telemetry) is passed in from
  // cliCloud.ts, never imported by the local modules themselves.
  if (args[0] === 'advise') {
    const { runAdviseCli } = await import('./local/adviseCli.js')
    process.exitCode = await runAdviseCli(args.slice(1), (await loadCloud()).afterAdviseApply)
    return
  }
  if (args[0] === 'cluster') {
    process.exitCode = await (await loadCloud()).runClusterCli(args.slice(1))
    return
  }
  // `cohort` is the command's former name, kept so an old pasted command still runs.
  if (args[0] === 'churn' || args[0] === 'cohort') {
    const { runCohortCli } = await import('./local/cohortCli.js')
    const c = await loadCloud()
    process.exitCode = await runCohortCli(args.slice(1), c.resolveRepoHash, c.repoHashScope?.())
    return
  }
  if (args[0] === 'find') {
    const { runFindCli } = await import('./local/findCli.js')
    const c = await loadCloud()
    process.exitCode = await runFindCli(args.slice(1), c.resolveRepoHash, c.repoHashScope?.())
    return
  }
  if (args[0] === 'trace') {
    const { runTraceCli } = await import('./local/traceCli.js')
    process.exitCode = await runTraceCli(args.slice(1))
    return
  }
  if (args[0] === 'patterns') {
    const { runPatternsCli } = await import('./local/patternsCli.js')
    const c = await loadCloud()
    process.exitCode = await runPatternsCli(args.slice(1), undefined, c.resolveRepoHash, c.repoHashScope?.())
    return
  }
  if (action === 'subcommand') {
    console.error(`Unknown command: ${args[0]}\n\n${USAGE}`)
    process.exitCode = 1
    return
  }
  if (action === 'explain') {
    const explain = (await loadCloud()).maybeRunExplainPayload(args)
    if (explain) {
      process.exitCode = await explain
      return
    }
  }
  if (action !== 'server') {
    const parsed = parseServerFlags(args)
    console.error(`${parsed.ok ? `Unknown option: ${args[0]}` : parsed.error}\n\n${USAGE}`)
    process.exitCode = 1
    return
  }
  // The bare run's flags are its environment variables by another name (cliArgs.ts's
  // SERVER_FLAGS) — set before server.js reads them, so a flag wins over the shell's value.
  const flags = parseServerFlags(args)
  if (flags.ok) Object.assign(process.env, flags.env)
  await import('./server.js')
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
