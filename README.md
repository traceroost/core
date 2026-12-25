<h1>
  <img src="media/brand/wordmark-mid.png" alt="TraceRoost" height="40">
</h1>

> **Note:** AgentLens is now **TraceRoost**. Already using AgentLens? See [Upgrading from AgentLens](#upgrading-from-agentlens).

[![CI](https://github.com/traceroost/core/actions/workflows/ci.yml/badge.svg)](https://github.com/traceroost/core/actions/workflows/ci.yml)
[![E2E](https://github.com/traceroost/core/actions/workflows/windows-e2e.yml/badge.svg)](https://github.com/traceroost/core/actions/workflows/windows-e2e.yml)
[![License](https://img.shields.io/github/license/traceroost/core)](LICENSE)

![TraceRoost dashboard showing OTel traces, live run monitoring, and agent observability charts](https://static.traceroost.com/demo.6e5c33221548.gif)

**Are you flying blind with your AI coding agents?** If you aren't collecting telemetry from them, you are. TraceRoost is local monitoring and observability for agentic AI coding tools: it shows what's actually happening inside each run, and what to tune to get the same work done faster and for less. It keeps your traces on your machine and uploads nothing unless you link it to [TraceRoost Cloud](#for-teams-traceroost-cloud).

TraceRoost supports **Claude Code, Codex, GitHub Copilot, OpenCode, Cursor CLI, and Antigravity CLI** (best effort). It receives **OpenTelemetry traces** from Claude Code, Codex, and GitHub Copilot in real time, giving you span timing, time-to-first-token, per-tool latency, and file diffs. It also reads the **local log files** each agent writes automatically (including OpenCode's **SQLite database**, Cursor CLI's transcript files and Antigravity's transcripts and per-conversation databases) as a zero-config fallback that backfills history from before you set anything up. Both sources appear in one dashboard; OTel takes precedence when available.

Two things it does that a usage dashboard doesn't:

- **Catches agents that are stuck.** Sixteen named signals (repeated tool calls, oscillating edits, recurring errors, runaway scope, hallucinated dependencies, unverified test runs, avoidable cache misses, and more), each with a correction prompt you can paste straight into the session. [See the full list →](#recommendations--signals)
- **Tells you what to fix in your instructions file.** The Advisor reads across traces and suggests concrete additions to your CLAUDE.md or AGENTS.md, including hot files the agent rediscovers from scratch on every run. [More →](#features)

### For teams: TraceRoost Cloud

Each developer links their TraceRoost to a shared org on [TraceRoost Cloud](https://traceroost.com), and you see the whole team in one place: what your coding agents cost by developer, agent, model and repo, whether each change to your instruction files made the work cheaper and smoother, and the Advisor across everyone's traces. **Free for up to 3 developers, every feature, no card**; more developers are a paid seat each ([pricing](https://traceroost.com/pricing)). Linked machines send per-trace counts, timings and hashed IDs, plus each repo's name if you agree, never your code, prompts or file names ([exactly what's sent](https://traceroost.com/privacy)). To link, click the cloud icon in the dashboard's top bar.

**Quick start: the desktop app is the recommended way to run TraceRoost.** TraceRoost records live traces only while it is running: agents send their telemetry once and don't queue or retry, so anything they send while TraceRoost is closed is lost. The desktop app keeps collecting in the background behind its menu bar or tray icon after you close its window. Turn on **Launch at Login** in that menu once, and it also starts with your computer.

| Way to run | Get it | Then |
| --- | --- | --- |
| **Desktop app** (recommended; macOS, Linux, Windows; no Node.js needed) | [Download from the latest release](https://github.com/traceroost/core/releases/latest) | Open TraceRoost like any other app, then turn on **Launch at Login** in its menu bar or tray menu |
| **VS Code extension** (also Cursor, Windsurf, VSCodium, …) | [Install from the Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlens.agentlens-dashboard) or [Open VSX](https://open-vsx.org/extension/agentlens/agentlens-dashboard) (Cursor, Windsurf, VSCodium) (listed as `agentlens.agentlens-dashboard`; that's TraceRoost, the id was kept from the rename) | Open the **TraceRoost** view in the Activity Bar, then its graph icon (or **TraceRoost: Open Dashboard**) for the full dashboard. It collects only while your editor is open |
| **Terminal** (servers, VMs and SSH-only boxes, or if you prefer a terminal; Node.js 22+, or Homebrew on macOS/Linux) | `npx traceroost@latest`, or `brew install traceroost/tap/traceroost`, then `traceroost` | The dashboard opens at <http://localhost:4315> (another port: add `--ui-port <port>`; [more](#moving-the-dashboard-to-another-port)). Install it as a background service, below |

Each one asks before it sets your agents up. Say yes (**Set up agents**), so your agents send their telemetry to TraceRoost on this computer. History appears immediately; restart your agents for live traces.

Run TraceRoost on the same computer as your agents. They send it their prompts, tool output and file diffs over plain HTTP, unencrypted and, on the default address, with no password, which is safe only because nothing outside your computer can reach it. [Why TraceRoost runs on your machine](#why-traceroost-runs-on-your-machine) explains this.

**Keep it running** (terminal installs). A terminal run stops when you close the terminal, and if TraceRoost isn't running when an agent sends OTel data, that data has nowhere to go and is lost, no retry. Install it as a background service that starts at login instead (the recommended way to run it from a terminal):

```bash
npx traceroost@latest service install     # with Homebrew: traceroost service install
```

Manage it later with `traceroost service status`, `service stop`, `service uninstall`, etc. See [Ways to Run](#ways-to-run) below to customize ports/data directory, or for Docker. Does a dev server of yours need the dashboard's port? [Move the dashboard](#moving-the-dashboard-to-another-port) in one step.

- [Features](#features)
- [Data Sources](#data-sources)
  - [OpenTelemetry traces (primary source)](#opentelemetry-traces-primary-source)
  - [Log file ingestion (fallback source, VS Code-family IDEs and native process only)](#log-file-ingestion-fallback-source-vs-code-family-ides-and-native-process-only)
  - [What each agent gives you, source by source](#what-each-agent-gives-you-source-by-source)
    - [Claude Code](#claude-code)
    - [Codex CLI](#codex-cli)
    - [GitHub Copilot](#github-copilot)
    - [OpenCode](#opencode)
    - [Cursor CLI](#cursor-cli)
    - [Antigravity CLI](#antigravity-cli)
- [Cost Estimation](#cost-estimation)
- [Exporting and Importing Trace Data](#exporting-and-importing-trace-data)
  - [Export](#export)
  - [Import](#import)
- [Recommendations \& Signals](#recommendations--signals)
- [Ways to Run](#ways-to-run)
  - [Local (OTel and log files)](#local-otel-and-log-files)
  - [VS Code Extension (OTel and log files)](#vs-code-extension-otel-and-log-files)
  - [Desktop app (macOS, Linux, Windows)](#desktop-app-macos-linux-windows)
  - [Docker (OTel only)](#docker-otel-only)
    - [Configuring Agents for Local / Docker](#configuring-agents-for-local--docker)
- [Upgrading from AgentLens](#upgrading-from-agentlens)
- [Manual Configuration](#manual-configuration)
  - [GitHub Copilot](#github-copilot-1)
  - [Claude Code](#claude-code-1)
  - [Codex](#codex)
- [Local Mode Options](#local-mode-options)
  - [Native process (terminal)](#native-process-terminal)
  - [Background Service (macOS / Windows / Linux)](#background-service-macos--windows--linux)
  - [Headless forwarder (servers, VMs, SSH-only boxes)](#headless-forwarder-servers-vms-ssh-only-boxes)
  - [Moving the dashboard to another port](#moving-the-dashboard-to-another-port)
  - [Docker (OTel only)](#docker-otel-only-1)
  - [Node.js (from source)](#nodejs-from-source)
  - [Editions](#editions)
- [Network](#network)
- [Why TraceRoost runs on your machine](#why-traceroost-runs-on-your-machine)
- [Uninstall](#uninstall)
- [Automation Prompts File](#automation-prompts-file)
  - [How it works](#how-it-works)
- [VS Code Commands](#vs-code-commands)
- [Extension Settings](#extension-settings)
- [AI Usage Disclosure](#ai-usage-disclosure)
- [License](#license)
- [Disclaimer](#disclaimer)

## Features

- **OpenTelemetry collection:** Built-in OTel receiver captures real-time traces and logs from Copilot, Claude Code, and Codex with no external infrastructure; TraceRoost asks before setting your agents up, then keeps its port in their settings current
- **Log file ingestion:** Reads local log files and databases written automatically by each agent as a zero-config fallback (including JSONL logs for Claude Code, Codex, Copilot, Cursor CLI and Antigravity, and OpenCode's and Antigravity's SQLite databases), backfilling history when OTel isn't configured (VS Code-family IDEs and native process only)
- **Traces Table:** Drill into any trace: expand a row to see a full span waterfall, turn-to-tool flow graph, tool distribution chart, and modified files, all without leaving the trace list. Filter by agent, language, repo, git outcome, data source, initiator, time range or text; the agent pills and language list offer only what your traces contain, and changing the sort returns to page 1
- **Files Changed:** The Files sub-tab tracks every file created or modified by a trace, organized with inline before/after diffs. A git-outcome banner then classifies each file as Merged (reached the trunk branch), Committed, or still Uncommitted by comparing against local git history after the fact. It answers "did this trace's changes actually survive?" The same verdict drives the Traces table's **Out** column and Outcome filter (VS Code extension and native process; not available in Docker mode, the same host git-repo access limitation as log file ingestion)
- **Language & Change Size:** Each trace gets a primary language (and a secondary one when it touched more than one) from a fixed list (TypeScript, JavaScript, Python, Go, Rust, Java, C#, C/C++, Ruby, PHP, Swift, Kotlin, Dart, Shell, SQL, HTML and CSS, plus Other code, e.g. PowerShell, Scala, Lua), taken from the extensions of the files the agent read and changed, each distinct file counted once (Vue/Svelte components count as TypeScript when the trace touched TypeScript, else JavaScript). A trace that touched no code file is named by the kind of file it did touch: Docs, Config (including lockfiles), Data or Assets. No code means only files of no recognised kind; No files means no file at all (shown blank in the Lang column). Change size is the agent's own, not git stats: files changed and lines added/removed by its edit and write tool calls. Shown as the Traces table's **Lang** and **Changes** columns and in the expanded trace, filterable by **Language**, broken down in Analytics, and included in exports. Traces stored before this existed show "—"
- **One-shot / Retry Rate:** Tracks what fraction of edited files reached their final state in a single edit pass vs. needed retries, per trace (Files sub-tab) and aggregated per-agent in Analytics, as a proxy for correction effort
- **Analytics:** What happened across the active time range, one view at a time from a left menu. **Cost:** estimated cost per day stacked by agent (the total and cost per trace against the previous period), a day-by-agent cost table, tokens per day, and plan limits when you turn them on. **Output:** tokens over time by outcome (merged / committed / uncommitted), code changes over time (lines added/removed and files changed by the agent's own edits, not git stats; traces without line data are left out and counted in a note), and a by-language table (files, lines, traces, cost and tokens per primary language). **Efficiency:** an efficiency map (cost vs. turns, colored by cache hit rate), hot files ranked by access frequency, and context growth. **Agents:** a side-by-side comparison of Copilot, Claude, Codex, OpenCode, Cursor CLI and Antigravity (token totals, cache rates, TTFT, lines changed, one-shot rate and top tools)
- **Advisor:** What to change and whether it worked, in three views. **Recommendations:** a "How to spend less" list ranking the biggest savings, plus per-repo suggestions for your agent instruction file (CLAUDE.md, AGENTS.md or similar), drawn from hot files the agent rediscovers every trace, loop patterns, rising turn counts and scope problems. Each suggestion has ready-to-copy instruction text and an inquiry prompt to paste into your agent. **Instruction files:** which instruction files each repo has for the agents working in it. **Results:** whether each suggestion you applied worked, comparing the repo's traces before and after it per trace (turns, cost, cache reuse, signals, errors, work landed) and, with Show plan limits on, peak weekly usage with each applied suggestion marked. **Apply** appends a suggestion to the file you pick (CLAUDE.md, .github/copilot-instructions.md, AGENTS.md for Codex/OpenCode/Cursor CLI/Antigravity, or a `.cursor/rules/traceroost.mdc` Cursor rule): in VS Code for the open folder, in standalone/npx mode for every repo in your traces, grouped by repo.
- **Plan Limits:** Off by default, because the readings are approximate; turn on **Show plan limits** in Settings. For Claude Pro/Max and ChatGPT-plan users: how full your 5-hour and weekly windows are, how much of them each trace used, when a limit blocked you, and how much of your weekly limit the Advisor's fixes would save: live in the sidebar, charted in Analytics, and as a Traces column. Read only from files Claude Code and Codex already write (no credentials, no network); Copilot, Cursor and OpenCode don't record plan limits, so nothing appears for them
- **Cost Estimation:** Estimates trace cost for Copilot, Claude Code, Codex, and OpenCode (all token-based), broken down by model in a day-grouped table; Cursor CLI records no token counts, so its traces carry no cost; Antigravity traces are priced only when the conversation's database holds their token counts
- **Efficiency & Inefficiency Detection:** Surfaces context bloat, redundant tool calls, cache misses, and sixteen signals with suggested prompts to correct course
- **Configurable Alerts:** Threshold-based notifications for context-window size, turns, errors, active time, zero cache use, repeat tool calls, plan-limit windows, and estimated daily cost, per-agent or shared
- **Automated Prompts:** The Alerts panel's Automation tab (bell icon) configures threshold-based automations (Context Compaction, Loop Breaker, Error Cascade Stop, Turn Limit Wrap-up) that trigger a correction prompt when a trace crosses a limit, delivered as a notification or written to a file for agent consumption; agents can also poll for them via the MCP server's `check_automation_triggers` tool
- **Export:** **Export…** on the Traces filter row exports the filtered traces as JSON, CSV, or Markdown (redacted or full); respects the active time range, agent, language, prompt text, repo, source, and From (initiator) filters. The extension writes the file to your workspace root; the standalone dashboard downloads it in your browser
- **Import:** Import traces from a previous TraceRoost JSON export: drop the file on the dashboard or use **Import traces…** in ⚙ Settings; shows a preview with trace count by source and date range, imports with live progress and automatic deduplication (existing traces are skipped)
- **MCP Server:** Exposes your own trace history to Claude Code (or any MCP-compatible agent) so it can query its recent work, cost, and recurring file/loop patterns before starting a task, instead of you checking the dashboard yourself. Runs by default on port `4316`; register it with `claude mcp add --transport http --scope user traceroost http://localhost:4316/mcp` (the in-app Help tab's MCP section has the full setup and tool list). In VS Code the extension also offers it to VS Code's own chat agent, with no setup
- **Make a suggestion:** The header's suggestion icon opens TraceRoost's public suggestion page in your browser; the link carries only the TraceRoost version and the current tab's name, never your traces or workspace

## Data Sources

A **trace** is one prompt-to-response cycle of an agent. A turn is a single, complete unit of back-and-forth communication with a large language model: one input message and its corresponding response. In TraceRoost that is one LLM call, so a trace can contain many turns; the Traces table's Turns column counts them.

TraceRoost collects data from two independent sources per agent. Each trace row shows a badge (**OTel** or **Log**) indicating where its data came from. If both capture the same trace, OTel always wins and the badge upgrades automatically.

### OpenTelemetry traces (primary source)

The VS Code extension runs a built-in OTel HTTP receiver on port `4318` and, once you say yes, configures each agent to send to it. The native process and Docker modes also expose the same receiver. OTel data is the richest source: real-time span timing, time-to-first-token, per-tool latency, loop detection signals, file diff content, and streaming speed. Traces from OTel show an **OTel** badge.

See [Manual Configuration](#manual-configuration) for the specific settings each agent needs. OTel is the only data source available in Docker mode.

### Log file ingestion (fallback source, VS Code-family IDEs and native process only)

TraceRoost also reads the local log files that Claude Code, Codex, GitHub Copilot (Copilot CLI and Copilot Chat), OpenCode, Cursor CLI and Antigravity CLI write automatically to your home directory. This requires no configuration and backfills trace history that predates OTel setup. Log-sourced traces show a **Log** badge. **Not available in Docker mode:** the container cannot access host log directories without explicit volume mounts for every agent path.

| Agent | Log file location (Mac/Linux) | Windows |
| --- | --- | --- |
| **Claude Code** | `~/.claude/projects/<project>/<session>.jsonl` | `%USERPROFILE%\.claude\projects\...` (also `%APPDATA%\Claude\projects\...`) |
| **Codex CLI** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, and `~/.codex/archived_sessions/` (where Codex 0.167+ moves a finished session) | `%USERPROFILE%\.codex\sessions\...`, `%USERPROFILE%\.codex\archived_sessions\...` |
| **Copilot CLI** | `~/.copilot/session-state/<session>/events.jsonl` | `%USERPROFILE%\.copilot\session-state\...` |
| **Copilot Chat** | `~/Library/Application Support/<IDE>/User/workspaceStorage/…/chatSessions/` (and `…/User/globalStorage/emptyWindowChatSessions/` for windows with no folder open) | `%APPDATA%\<IDE>\User\workspaceStorage\…\chatSessions\` (and `…\User\globalStorage\emptyWindowChatSessions\`) |
| **OpenCode** | `~/.local/share/opencode/opencode.db` (SQLite) | `%APPDATA%\opencode\opencode.db` |
| **Cursor CLI** (`cursor-agent`) | `~/.cursor/projects/<workspace>/agent-transcripts/<session>/<session>.jsonl` | `%APPDATA%\Cursor\projects\...` (unconfirmed) |
| **Antigravity CLI** (`agy`, best effort) | `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`, `~/.gemini/antigravity-cli/conversations/<conversation>.db` (SQLite), `history.jsonl` | `%USERPROFILE%\.gemini\antigravity-cli\...` (unconfirmed) |
| **Claude Code plan limits** | `~/.claude.json` (only `oauthAccount.accountUuid` and `cachedUsageUtilization` are read; the file's email and project history are not read or stored) | `%USERPROFILE%\.claude.json` |

Copilot Chat traces are scanned across all installed VS Code-family IDEs automatically: VS Code, VS Code Insiders, Cursor, Windsurf, VSCodium, Trae, and Kiro. (That's Cursor *the IDE's* built-in Copilot Chat scanning, unrelated to the standalone Cursor CLI agent above, which TraceRoost ingests directly.)

Loading is incremental and runs in the background, sorted newest-first so recent traces appear immediately. A 30-second poll picks up new traces as they complete.

Non-default locations: `CLAUDE_CONFIG_DIR` (Claude Code), `CODEX_HOME` (Codex), `OPENCODE_DATA_DIR` (OpenCode) and `ANTIGRAVITY_CLI_DIR` (Antigravity CLI) are honored, each as a comma-separated list of directories. Without them, OpenCode's database is looked for under `$XDG_DATA_HOME/opencode` when `XDG_DATA_HOME` is set (else `~/.local/share/opencode`), Cursor CLI's transcripts also under `$XDG_CONFIG_HOME/cursor/projects`, and on Windows Codex's sessions also under `%LOCALAPPDATA%\Codex\sessions` and `%APPDATA%\Codex\sessions`.

To disable log ingestion: set `traceRoost.enableLogIngestion` to `false` in VS Code settings (or use the toggle in the gear-icon Settings panel).

**Clear All Data** (Settings) only deletes TraceRoost's own stored copy. It never touches these source log files, and log-sourced traces will simply be re-read on the next scan. TraceRoost has no way to delete the log files themselves; do that directly at the paths above if you want them gone.

### Supported agents

How much testing stands behind each agent, and the newest version a real capture of it was checked against:

<!-- support-matrix:start (generated from src/adapters/registry.ts — a test fails if this drifts) -->
| Agent | Reads | Support level | Last verified version |
|---|---|---|---|
| Claude Code | OTel, log files | Verified | 2.1.332 |
| Codex | OTel, log files | Verified | 0.167.0 |
| Copilot CLI | OTel, log files | Fixture-tested | 1.0.115 |
| Copilot (VS Code) | OTel, log files | Best effort | none yet |
| OpenCode | SQLite database | Fixture-tested | none yet |
| Cursor CLI | log files | Fixture-tested | none yet |
| Antigravity | log files, SQLite database | Best effort | none yet |
<!-- support-matrix:end -->

- **Verified:** the real agent runs in CI on every release and nightly, and each release gets a committed fixture. A confirmed format break gets a patch release within 2 working days.
- **Fixture-tested:** committed fixtures and contract tests, and a headless CI run where the agent has one. Breaks are fixed as soon as practical.
- **Best effort:** fixtures captured by hand; checked when a release is noticed. Breaks are fixed as soon as practical. Antigravity is the exception: no real capture exists yet, so it is built from third-party evidence and synthetic fixtures (see [Antigravity CLI](#antigravity-cli)).

When an agent release changes what TraceRoost reads, Settings → **Agents** and a banner on the Traces tab say so for that agent and version, and `traceroost doctor` exits non-zero. **Report this** opens a GitHub issue with only names, counts and key/value-type structure. You see the whole body first, and nothing is sent unless you file it. A new agent is added at *Fixture-tested* or better; Antigravity, added at *Best effort* before any real capture, is the one exception.

### What each agent gives you, source by source

The general picture above is the same for every agent: OTel is richer, logs are zero-config. The specifics (exact fields, what's missing without OTel, which config unlocks what) differ enough per agent to be worth stating individually:

#### Claude Code

**Log files** (automatic, no setup): `~/.claude/projects/<project>/<session-uuid>.jsonl`

Each file is one conversation, and each prompt in it is one trace, keyed by the prompt's own `promptId`, so the OTel copy of the same prompt lands on the same row instead of a second one, and a resumed session updates the turns it copied rather than duplicating them. `assistant` entries carry per-turn token counts (input, output, cache read/write). `user` entries carry the prompt text. Tool calls are embedded in message content blocks. Subagent transcripts (`<session-uuid>/subagents/agent-*.jsonl`) are counted in the prompt that started them, not as traces of their own.

- **Available from logs:** prompt, model, workspace, timestamps, all token counts, tool names, files read/written. Several signals can fire from this log alone (repeated tool calls, edit/revert cycles, runaway steps, hallucinated imports, degraded runaway-cost detection).
- **Not in logs:** TTFT, per-tool latency, streaming speed, and the signals that need per-tool error/result detail (error recurrence, chronic tool failures, failed check submission); those need OTel.

Claude Code also makes model calls beside the conversation: suggesting your next prompt, summarizing when it compacts, and naming the session. It bills them but never writes them to the transcript, so a trace read only from the log counts fewer tokens than you used (about 13% fewer on one long session checked, with prompt suggestions on). OTel reports these calls. Context Flooding Risk never fires for Claude Code from either source, because Claude Code doesn't report a tool result's full size. The in-app Help tab's Signals section has the per-signal breakdown.

**OTel** (richer, requires env config): trace spans via `/v1/traces` and supplemental log records via `/v1/logs`.

With the recommended configuration (all three `OTEL_LOG_*` vars): prompt text, token counts, model, tool names, tool arguments, file paths, and full file diff content are all available. The three `OTEL_LOG_*` vars are not enabled by default; without them, tool arguments are absent and prompt text is omitted.

#### Codex CLI

**Log files** (automatic, no setup): `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, plus the flat `~/.codex/archived_sessions/`, where Codex 0.167 and later move a session once it finishes

`turn_context` entries carry the model name. `event_msg` entries with `type: token_count` carry per-turn cumulative token usage. The user's prompt text is present: as an `event_msg` with `type: user_message` before 0.167, and from 0.167 as an `item_completed` carrying a `UserMessage` item. Each prompt-to-response cycle (what Codex calls a turn) is one trace, keyed by Codex's own `turn_id`, the same key its OTel copy gets.


- **Available from logs:** prompt text, model, timestamps, token counts (input, output, cache read).
- **Not in logs:** tool names, TTFT, latency.

**OTel** (richer, requires config): primarily flat OTLP log records (`/v1/logs`); adding `trace_exporter` also emits timing spans. With `log_user_prompt = true` and both exporters: prompt text, token counts, model, TTFT, tool names and results, and span timing are all present.

#### GitHub Copilot

Two surfaces, two formats: the **CLI** writes `events.jsonl` logs; **Copilot Chat** (the VS Code-family extension) writes per-conversation `chatSessions/` files (see the table above), both read with no setup. The OTel guidance below applies to both.

**CLI log files** (automatic, no setup): `~/.copilot/session-state/<session-uuid>/events.jsonl`

`session.start` carries the model and workspace. `user.message` carries the user prompt; each one starts a trace. `assistant.message` carries per-turn output token counts. `session.shutdown` carries total context size.


- **Available from logs:** prompt, model, workspace, timestamps, output tokens, total context size, tool names.
- **Not in logs:** input tokens per turn (estimated from shutdown totals), TTFT, cache token breakdown.

**OTel** (richer, requires VS Code settings): trace spans via Copilot's built-in OTel exporter. Prompt text, token counts (input, output, cache read), model, TTFT, tool names, arguments, and results are all present natively. Cache write counts are not exposed; Copilot manages cache creation server-side.

#### OpenCode

**SQLite database** (automatic, no OTel setup needed): `~/.local/share/opencode/opencode.db`

OpenCode stores all trace data in a local SQLite database. TraceRoost reads this directly; no agent configuration or OTel setup is required. The database uses WAL (Write-Ahead Log) mode; TraceRoost merges the WAL at read time so traces are visible immediately after each run.

Each user message and the replies to it are one trace; a subagent's model calls are counted in the trace that started it. Both of OpenCode's storage layouts are read: 1.x's, and the tables 2.0 and later use. Available from the database: trace ID, user prompt, model name per model call, workspace directory, timestamps, all token counts (input, output, reasoning, cache read/write), tool calls with names, inputs/outputs, and per-tool error status. Unlike every other log source, that per-tool error status means most signals can actually fire from OpenCode's database alone. It's the one log-only exception noted throughout the in-app Help tab's Signals section.

Not available: time-to-first-token, per-tool execution timing and streaming speed. TraceRoost reads OpenCode's database, not its telemetry, because OpenCode's OpenTelemetry export is experimental and not yet documented. Two signals still don't fire: edit/revert cycles and hallucinated imports need before/after edit content that only Claude Code (its own log, or OTel) and Copilot (OTel) capture. Traces show a **Log** badge and a blue info banner in the Overview tab noting the timing limitations.

Override the default database location with the `OPENCODE_DATA_DIR` environment variable (comma-separated for multiple directories).

#### Cursor CLI

**Log files** (automatic, no setup): `~/.cursor/projects/<sanitized-workspace>/agent-transcripts/<session-uuid>/<session-uuid>.jsonl`

This is Cursor's standalone terminal agent (`cursor-agent`, installed via `curl https://cursor.com/install -fsS | bash`), not Cursor the IDE's built-in composer/chat agent. Those are separate products with separate storage; see the note in the log-location table above.

Each `user` line starts a trace. Available from logs: prompt, tool calls (names, arguments, file paths touched), the last turn's success/failure. Each trace starts at the time Cursor stamps on its prompt (to the minute) and ends where the next one starts; the last ends at the transcript file's last write.

Not available, confirmed by direct inspection rather than assumed: **token/usage counts, model name, workspace path, and per-tool error detail**: none of these exist anywhere in Cursor CLI's local storage today. These show as an honest unpriced/unknown gap (matching every other unrecognized-model session) rather than a guessed number. Cursor's OpenTelemetry export is offered to enterprise accounts, and otherwise only through third-party hook scripts; TraceRoost doesn't ingest either yet, so Cursor CLI traces always carry a **Log** badge.

#### Antigravity CLI

**Best effort.** Google's Antigravity CLI (`agy`) publishes no storage format, and no real capture has been checked yet. This reader is built from an open-source session viewer's reverse engineering (protobuf field numbers for token counts and models read from descriptors built into official agy 1.1.x binaries and checked against real databases; database layout, step types and tool names recorded from real agy sessions) and from synthetic fixtures. TraceRoost decodes defensively, so a record it doesn't recognize yields nothing rather than a wrong number. It reads only the CLI's tree, `~/.gemini/antigravity-cli/` (override: `ANTIGRAVITY_CLI_DIR`), never the Antigravity app or IDE trees (`~/.gemini/antigravity`, `~/.gemini/antigravity-ide`) or `antigravity-backup`, and skips encrypted `*.pb` conversation streams and `implicit/`.

**Log files and SQLite database** (automatic, no setup): per conversation, `brain/<conversation>/.system_generated/logs/transcript.jsonl` (one line per step: prompts, assistant text, tool calls) and `conversations/<conversation>.db` (token usage and model per model call, as protobuf blobs; its WAL is merged at read time, like OpenCode's). `history.jsonl` and `cache/last_conversations.json` supply the clean prompt text and the workspace.

Each prompt is one trace, keyed by its step index in the conversation. Available: prompt (agy's injected `<USER_REQUEST>`/`<ADDITIONAL_METADATA>` envelope removed), timestamps per step, workspace, tool calls with their arguments and the files they read or edited, and (when the conversation's database exists) uncached input, output (thinking included) and cache-read tokens per model call, and the model (the effort the user picked, e.g. `gemini-3.7-flash-high`, is priced at its model's rate).

Not available: tool results, exit codes and errors (agy doesn't store them in plain text), per-call durations or time-to-first-token, a separate thinking-token count, cache-write tokens, and the agy version (only a schema fingerprint of the database). Without the conversation's database (an older `.pb`-only conversation, or one whose database hasn't been written yet), a trace has no token counts and its cost shows as unknown, not $0. There is no OTel path: agy has no native exporter yet ([google-antigravity/antigravity-cli#366](https://github.com/google-antigravity/antigravity-cli/issues/366)), so Antigravity traces always carry a **Log** badge. Antigravity reads `AGENTS.md`, which the Advisor's suggestions apply to; it also reads a legacy `GEMINI.md`, which TraceRoost doesn't check or write.

## Cost Estimation

The **Analytics** tab (Estimated Cost section) shows the dollar cost of Copilot, Claude Code, Codex, and OpenCode traces. Cursor CLI traces aren't included: Cursor CLI stores no token counts or model name, so there is nothing to price. Antigravity traces are priced from the token counts in the conversation's database, at the Gemini rate for the model (its effort suffix dropped); without that database they carry no cost.

**Copilot**, **Claude Code**, **Codex**, and **OpenCode** all use token-based pricing, charging per input/output/cache token at per-model rates. Claude Code is billed against the Anthropic API at standard per-token rates (input, cache write, cache read, output) depending on model (Opus, Sonnet, or Haiku). Codex is billed against the OpenAI API. OpenCode is priced by the model each trace used, including OpenCode Zen's models.

The Estimated Cost section includes a per-trace bar chart with a daily aggregate line (right axis), a multi-dimensional table grouped by date and agent showing input, output, cache create, cache read, total tokens, and cost, and a model breakdown table. Some models carry a "long context" surcharge above a per-model token-per-call threshold; see [PRICING_SOURCES.md](PRICING_SOURCES.md) for which ones and the exact thresholds.

All figures are estimates, not your actual bill. Rates are sourced from each provider's public pricing docs; see [PRICING_SOURCES.md](PRICING_SOURCES.md) for the authoritative URL for each billing model and notes for maintainers on keeping rates current.

## Exporting and Importing Trace Data

### Export

**Export…** on the Traces tab's filter row (or `TraceRoost: Export Traces…` in VS Code) saves trace summaries in your choice of three formats, redacted (the default) or in full. Where the file goes depends on how you run TraceRoost:

- **VS Code extension:** written to your workspace root (or, with no folder open, to the extension's global storage folder) and opened in an editor tab.
- **Standalone server** (`npx`, the background service, Docker): downloaded by your browser.

The formats:

- **JSON** (default): one structured record per trace: prompt text, agent and model, timing, token and cache counts, tool-call counts, files read and changed, loop signals, language (primary and secondary), and change size (files changed, lines added/removed). This is the only format **Import** reads back in.
- **CSV:** one row per trace, with array/object fields (models, files, tool counts, loop signals) flattened into semicolon-joined cells. Built for dropping into a spreadsheet.
- **Markdown:** one section per trace with the same data laid out as a readable report, prompt included as a blockquote. Built for sharing.

Each format is available both as the full export and as a redacted export (prompt text and file paths replaced with `[redacted]`). Filenames follow `export_sessions_<timestamp>.<ext>` (or `export_redacted_sessions_<timestamp>.<ext>` for the redacted version), with `<ext>` matching the format chosen (`json`, `csv`, or `md`).

An export contains the traces that match the dashboard's current filters: time range, agent, language, prompt text, repo, source (OTel / Log) and From (User / Agent). In the extension it draws from the full SQLite trace history, not just the active window, so every matching past trace is included. The standalone dashboard builds the file in the browser from the traces it has loaded, so it holds the matching traces in the server's in-memory history.

> **Note:** `pnpm run demo -- --file <export.json>` can replay a JSON export, but only approximately: a trace summary carries no per-turn timeline, so each trace is rebuilt as synthetic spans. For a faithful replay, use the raw spans written by the `TraceRoost: Export Live OTel Spans (debug)` command (spans still in the live window only) or a captured fixture. See [DEMO.md](DEMO.md) for the full replay/demo toolchain.

### Import

**Import** loads traces from a previous TraceRoost **JSON** export file into the current installation, useful for migrating data to a new machine, sharing trace history across team members, or restoring a local backup. CSV and Markdown exports are one-way (for external consumption) and can't be imported back.

1. Drop an `export_sessions_*.json` file anywhere on the dashboard, or open **Import traces…** in the ⚙ Settings panel (or run `TraceRoost: Import Traces…` in VS Code) and drop it there or click to browse
2. Review the preview: total traces, breakdown by agent source, and the date range covered
3. Click **Import**; progress updates live as traces are written; already-existing traces are skipped automatically

Import works in both VS Code extension mode and standalone server mode.

## Recommendations & Signals

The **Traces** tab (Overview sub-tab) and **Analytics** tab surface two categories of signal per trace:

**Efficiency insights:** problems you can fix by adjusting your prompts.

- Context bloat (input tokens growing rapidly across turns)
- Files read multiple times, duplicate searches, large tool results
- Tool failures, high turn count, oversized starting context
- Low cache hit rate, tool definition overhead

**Signals:** behavioral patterns indicating the agent is stuck or spiraling, plus cache and cost patterns that spend more than the work needed. These appear first in the list with a ↺ icon. Every signal names what you do about it and carries a one-line instruction written for the agent; **Copy** puts that instruction on the clipboard with the trace's evidence under it, ready to paste into the session.

| Signal | Fires when | What to do |
| ------ | ---------- | ---------- |
| **Tool Call Deadlock** | The same tool call (same arguments, same result) ran 30+ times with no file edit in between; other calls in between don't reset the count (critical at 50+) | Stop the session; tell the agent what the last result said and to change approach. A command whose output changes by itself (a clock, a live log) isn't a loop, so Ignore it |
| **Edit Reverted** | A file's edit is exactly undone by a later edit (critical if that revert was the file's last edit) | State the one final result you want, with priorities, rather than iterating; check whether two tests contradict each other |
| **Repeated Error** | The same error message (temp paths, timestamps and hashes stripped) recurs 3+ times (critical at 5+) | Find the cause yourself and tell the agent what actually exists; after two failed fixes, stop retrying |
| **Ambiguous Success / Escalating Scope** | More LLM + tool steps than a task of that size should take (45 / 110 / 250 by inferred complexity; critical at 2×) | Add a stopping condition and a scope (files, functions); split the task |
| **Context Runaway** | Over 4+ LLM calls, input grows 15,000+ tokens while the output ratio collapses to under 30% of its first value (critical past 50,000) | Stop and start a fresh session from a short summary of what was learned |
| **Chronic Tool Unreliability** | 5+ tool calls and 20%+ of them failed, many different one-off failures (critical at 40%) | Give exact paths, commands, package manager and runtime up front |
| **Context Flooding Risk** | One tool result over 10,000 characters (critical when such results total 300 KB) | Read with line ranges, tighten searches, filter long command output |
| **Fabricated Dependency** | An edit imports a package that is in no package.json or requirements.txt between the file and the workspace root, and not installed | Check the package exists and is spelled right; add it to the manifest if intended |
| **Unverified Submission** | The session's last tool call ran a test or build and it failed (a "0 failed" summary doesn't count), with nothing after it | Re-run the check and fix it before treating the work as done |
| **Multi-Step Oscillation** | A 2–5-step tool sequence (run tests → read log → …) repeats 5+ times with no edit (critical at 10+) | Ask what changed between attempts; supply the missing stack trace, value or spec |
| **Redundant Context Reload** | The same file read 3+ times with no write to it in between (critical at 6+) | Have the agent summarize what it knows; paste small stable files into the prompt; split long sessions |
| **Avoidable Cache Miss** | A call re-saved context to the model's cache instead of reusing the stored copy: at least 2,000 tokens and more than 5% of what it sent. A model's first call doesn't count; critical once the total reaches 90,000 tokens | Don't switch model, effort, permission mode or MCP servers mid-task; look for a timestamp stamped into the prompt |
| **Cache TTL Expiry** | After a pause longer than the cache keeps a stored copy (1 hour assumed), the context had to be saved again (critical at 3+ such pauses) | Work in bursts; on an API key the cache lives 5 minutes unless you choose the 1-hour TTL. A timing effect, not a prompt problem |
| **Poor Cache Utilization** | 2+ LLM calls, 2,000+ tokens of real cache activity, and under 30% of input read from cache (critical under 10%) | Find what changes near the top of the prompt turn to turn; see the two cache signals above |
| **Budget Overrun** | Trace cost exceeds `TRACEROOST_BUDGET_CAP_USD` (critical at 2×; off unless set) | Look for a loop elsewhere in the list; raise the cap if the task needed it |
| **Model Tier Mismatch** | No edits, 3+ tool calls of which 90%+ are read-only, an Opus-class model (above $3/M input; Sonnet doesn't count), under 300 output tokens per call | Send research to a smaller model (a `model: haiku` subagent in Claude Code); keep the premium model for edits. Warning only: a cost tip, not a fault |

Not every signal can fire from every source: most need live OpenTelemetry, and the Help tab's Signals section says for each one which agents' local logs are enough. It also states how well each threshold has been checked against real sessions: some are calibrated, several are still first guesses that have rarely fired. Use **Ignore** to dismiss a signal that represents intentional behavior.

## Ways to Run

### Local (OTel and log files)

The fastest way to get started: run directly on your machine with no install required. Because it runs natively it has full access to your local log files. Requires Node.js 22+.

```bash
# One-off: the @latest tag forces a fresh fetch (see note below)
npx traceroost@latest
bunx traceroost@latest

# Or install globally and run by command name
npm install -g traceroost@latest
traceroost

# Or with Homebrew (macOS or Linux), which installs Node.js too
brew install traceroost/tap/traceroost
traceroost
```

Open <http://localhost:4315> after the server starts. The OTLP receiver listens on port `4318`. Configure agents to point at `http://localhost:4318` (see [Manual Configuration](#manual-configuration)).

**Another dashboard port:** add `--ui-port <port>` to any of the commands above:
`npx traceroost@latest --ui-port 4400`, or `traceroost --ui-port 4400` for a global or Homebrew
install. That picks the port for that run only; to keep one, set it in **Settings → Dashboard port**
(see [Moving the dashboard to another port](#moving-the-dashboard-to-another-port)).

> **Always include `@latest`.** A bare `npx traceroost` (or `bunx`) re-runs whatever
> version npx cached the first time you ran it; it does **not** check npm for a newer release, so
> you can silently stay on an old version for weeks. `@latest` forces npx to resolve against the
> registry. If a bare run already cached an old copy, clear it with `rm -rf ~/.npm/_npx` (npx) or
> `npm cache clean --force`. A global install (`npm install -g`) has the same trap: re-run it with
> `@latest`, or `npm update -g traceroost`, to move forward.

> **Log file ingestion** reads local log files from `~/.claude/`, `~/.codex/`, `~/.copilot/`, OpenCode's SQLite database at `~/.local/share/opencode/`, Cursor CLI's transcripts at `~/.cursor/projects/`, and Antigravity CLI's transcripts and databases at `~/.gemini/antigravity-cli/` directly. See [Local Mode Options](#local-mode-options) for environment variables.

### VS Code Extension (OTel and log files)

The extension receives OTel traces in real time **and** reads local log files, so you get both live telemetry and full trace history automatically.

Works in **VS Code, Cursor, Windsurf, VSCodium, Trae, and Kiro**. Install from your IDE's extension marketplace, from the VS Code Marketplace directly, or from [Open VSX](https://open-vsx.org/extension/agentlens/agentlens-dashboard) (where Cursor, Windsurf and VSCodium install from).

1. **[Install from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlens.agentlens-dashboard)** (listed as `agentlens.agentlens-dashboard`; that's TraceRoost, the id was [kept from the rename](#upgrading-from-agentlens))
2. Open the **TraceRoost** view from the Activity Bar for a summary, then click its graph icon (or run **TraceRoost: Open Dashboard**) for the full dashboard: a panel inside your IDE, not a browser tab, so there's no localhost URL to visit for this mode
3. TraceRoost asks whether to set up Copilot, Claude Code, and Codex. Choose **Set up agents**, then restart any running agents to start streaming traces (skipped it? run **TraceRoost: Set Up Agents…** from the Command Palette)
4. Past trace history loads automatically from local log files, with no extra setup needed

The extension's receiver runs inside your editor, so it collects live traces only while the editor is open: an agent you run in a terminal while the editor is closed sends to nothing, and that telemetry is lost. To collect all the time, use the [desktop app](#desktop-app-macos-linux-windows) or the [background service](#background-service-macos--windows--linux); the extension then leaves agent setup to them.

### Desktop app (macOS, Linux, Windows)

The same local collector and dashboard as a normal desktop app with a menu bar / tray icon: no terminal and no Node.js to install. Download it from the [latest release](https://github.com/traceroost/core/releases/latest):

| Platform | Download | Notes |
| --- | --- | --- |
| Linux (x64, arm64) | `TraceRoost-<version>-linux-amd64.deb` / `-arm64.deb`, or the `.AppImage` | `sudo apt install ./TraceRoost-*.deb` |
| Windows 10/11 (x64, arm64) | `TraceRoost-<version>-win-x64.exe` / `-win-arm64.exe` (installer) | installs for your user only, no administrator needed. The builds are not code-signed, so SmartScreen warns on first run: **More info → Run anyway** |
| macOS 12+ (Apple Silicon, Intel) | `TraceRoost-<version>-mac-arm64.dmg` / `-mac-x64.dmg` | open the DMG and drag TraceRoost to Applications. The builds are signed and notarized |

It uses the same `~/.traceroost` data and settings as `npx traceroost` and the background service, and uses a running background service instead of starting a second collector. On macOS it doesn't open projects kept in OneDrive, Dropbox, Google Drive or Box unless you turn that on (see [Projects in OneDrive, Dropbox, Google Drive or Box](#projects-in-onedrive-dropbox-google-drive-or-box-macos)). Check a download with the release's `TraceRoost-desktop-<version>-SHA256SUMS`. Details, including uninstalling: [desktop/README.md](desktop/README.md).

**Keep it collecting.** Closing the window doesn't stop TraceRoost: it keeps running behind its menu bar or tray icon (on a Linux desktop with no tray, closing the window asks whether to keep it running). **Launch at Login** in that menu is off until you turn it on; once it's on, TraceRoost starts with your computer, so it is collecting again after every restart. **Quit** in that menu stops collecting. If a [background service](#background-service-macos--windows--linux) is already running, the app uses it and Quit leaves it running.

### Docker (OTel only)

> **Docker is the least capable way to run TraceRoost. Prefer the [desktop app](#desktop-app-macos-linux-windows), or the [background service](#background-service-macos--windows--linux) on a machine with no desktop.** The container is isolated from your host, so:
>
> - **No log file ingestion:** it receives OTel traces only, with no log-file backfill of past history or of sessions sent while it wasn't running.
> - **No agent auto-configuration:** auto-config writes to the *container's* filesystem, not your host's agent configs. Run the [setup scripts](#configuring-agents-for-local--docker) or follow [Manual Configuration](#manual-configuration).
> - **No git outcomes:** it can't see your local git repos.

```bash
# No volume: data lives in the container: it survives `docker stop`/`start`, but is lost
# when the container is removed, and a new container generates a new access token (always pulls latest)
docker run --pull=always -p 127.0.0.1:4315:3000 -p 127.0.0.1:4318:4318 traceroost/traceroost

# Persistent: data survives restarts (macOS/Linux)
docker run --pull=always -p 127.0.0.1:4315:3000 -p 127.0.0.1:4318:4318 \
  -v ~/.traceroost:/data \
  traceroost/traceroost

# Persistent: data survives restarts (Windows)
docker run --pull=always -p 127.0.0.1:4315:3000 -p 127.0.0.1:4318:4318 `
  -v "$env:USERPROFILE\.traceroost:/data" `
  traceroost/traceroost
```

The image binds to `0.0.0.0` inside the container, so (exactly like a native run with
`BIND_HOST=0.0.0.0`) **every request to the dashboard, the OTLP receiver and MCP needs the access
token** TraceRoost generates on first start. Without it the dashboard shows an "Unauthorized" page
and agents' exports are rejected with `401`. To get it:

```bash
# Read it from the config file (HOME is /data in the image, so it lives on the volume and
# survives container re-creation when you mount one):
docker exec <container> cat /data/.traceroost/config.json   # "authToken": "…"
```

Then open `http://localhost:4315/?token=<authToken>` once; the browser keeps a cookie, so plain
<http://localhost:4315> works afterwards. (The container's log shows the dashboard URL with the
token redacted, so it never lands in a log file, and with the container's internal port.)

Then pass it to the setup scripts below (`--token` / `-Token`, or `TRACEROOST_TOKEN`), or add it
by hand as `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>` (Codex: a
`headers = { "Authorization" = "Bearer <token>" }` entry inside each `otlp-http = { … }` table).

#### Configuring Agents for Local / Docker

Use the included setup scripts to configure agents automatically, or see [Manual Configuration](#manual-configuration) for the manual steps. For a local native run on `127.0.0.1` (the default) no token is needed; for Docker or LAN mode, add the token:

```bash
# macOS / Linux
chmod +x scripts/configure-agents.sh
./scripts/configure-agents.sh                        # native, loopback-bound
./scripts/configure-agents.sh --token <token>        # Docker / BIND_HOST=0.0.0.0
./scripts/configure-agents.sh --host 192.168.1.20 --token <token>   # TraceRoost on another machine
```

```powershell
# Windows (PowerShell)
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
.\scripts\configure-agents.ps1
.\scripts\configure-agents.ps1 -Token <token>       # Docker / BIND_HOST=0.0.0.0
```

## Upgrading from AgentLens

TraceRoost was renamed from AgentLens because several unrelated projects already used that name. The npm package is `traceroost` and the Docker image is `traceroost/traceroost`. The **VS Code extension kept its marketplace id** (`agentlens.agentlens-dashboard`); only the display name changed, so an installed AgentLens extension updates in place, nothing to reinstall. The old `agentlens-dashboard` npm package and `agentlens/agentlens` image get security fixes only, from the [`agentlens`](https://github.com/traceroost/core/tree/agentlens) branch.

**Still on npx, Docker, or the background service under the old name?** Moving over is a clean break: settings, the local data directory (`~/.traceroost`, previously `~/.agentlens`), and the background service all move to the new name:

1. Remove the old service: `agentlens service uninstall`
2. Install the new one: `npx traceroost@latest service install`
3. Let auto-config rewrite your agents' OTel settings on the next start (or use **Set up agents** in Settings)

Trace history stored under the old `~/.agentlens` directory is not migrated automatically; point `DATA_DIR` (or `service install --data-dir`) at it if you need it.

## Manual Configuration

The VS Code extension and the standalone (`npx`) server both offer to set up Copilot, Claude Code, and Codex, so you shouldn't need any of this by default. It's here for when you do:

- **It asks first.** Before TraceRoost changes any agent's settings, it asks: a notification in VS Code, a question in the terminal (`traceroost`, `traceroost service install`), or a banner in the dashboard when it runs as a background service. The choices are **Set up agents**, **Not now** and **Don't set up** (in the terminal: `y`, Enter, or `never`).
  - **Set up agents** lets it edit `~/.claude/settings.json`, `~/.codex/config.toml` and your editors' Copilot settings so the agents send their activity (including prompts and tool output) to TraceRoost on this computer.
  - **Not now** records nothing, so it asks again the next time it starts.
  - **Don't set up** stops the asking. Without setup the agents send no live traces, so TraceRoost sees only what their log files record.

  The answer is kept in `~/.traceroost/config.json` (`agentSetup`: `yes` / `no`) and shared by every TraceRoost on the machine. **Set up agents** in Settings counts as a yes, **Remove agent setup** as a no.
- **It never takes over your own collector.** A settings file that already sends OpenTelemetry somewhere other than localhost is left exactly as it is.
- **After the yes, starts only keep the port current.** Each later start updates TraceRoost's own endpoint (`http://localhost:<port>`) when it is still there and the port moved, and nothing else: a setting you removed, such as `OTEL_LOG_USER_PROMPTS`, stays removed, and nothing missing is added back. It only notifies (in a VS Code notification and the Output panel) when it changes something. Disable even that with the `traceRoost.autoConfigureAgents` setting.
- **Changed an agent's OTel settings by hand?** Use the **Set up agents** button in the Settings panel (gear icon), or `TraceRoost: Set Up Agents…`, to write TraceRoost's full set of values again; starts never do that on their own.
- **The background service always wins.** While a standalone TraceRoost runs on this machine (the background service, `traceroost` in a terminal, or the desktop app), the VS Code extension never changes agent settings itself, not even on startup, so the two never fight over which port the agents send to. Its `Set Up Agents…` and `Remove Agent Setup…` commands ask the service to do it instead (or, if it can't answer, point you at the service's dashboard).
- **Undo it any time.** **Remove agent setup** in Settings, `TraceRoost: Remove Agent Setup…` or `traceroost agents remove` takes out only what TraceRoost added (see [Uninstall](#uninstall)) and records a no. `traceroost agents setup` is the terminal's **Set up agents**.
- **Docker doesn't set up your host agents.** Inside the container it could only reach the container's own files, so it doesn't offer. Use the setup scripts below, or the manual steps per agent.
- Replace `4318` below with your custom port if you changed `traceRoost.otlpPort`.

### GitHub Copilot

**VS Code-family IDE extension:** Add to User Settings (`Cmd+Shift+P` / `Ctrl+Shift+P` → *Preferences: Open User Settings (JSON)*) in VS Code, Cursor, Windsurf, or any VS Code-family IDE:

```json
{
  "github.copilot.chat.otel.enabled": true,
  "github.copilot.chat.otel.exporterType": "otlp-http",
  "github.copilot.chat.otel.otlpEndpoint": "http://localhost:4318"
}
```

**Copilot CLI (standalone):** Add to your shell profile, then open a new terminal:

```bash
# macOS / Linux: add to ~/.zshrc or ~/.bashrc
export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318"
export OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=true
```

```powershell
# Windows: run once in PowerShell (persists across sessions)
[System.Environment]::SetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318", "User")
[System.Environment]::SetEnvironmentVariable("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT", "true", "User")
```

---

### Claude Code

The CLI and VS Code extension both read the same file. Add to the `"env"` block:

- **macOS/Linux:** `~/.claude/settings.json`
- **Windows:** `%USERPROFILE%\.claude\settings.json`

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA": "1",
    "OTEL_TRACES_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4318",
    "OTEL_LOG_TOOL_DETAILS": "1",
    "OTEL_LOG_TOOL_CONTENT": "1",
    "OTEL_LOG_USER_PROMPTS": "1"
  }
}
```

`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` enables span-level tracing; without it, prompts and LLM calls are indistinguishable and cache token breakdowns are unavailable. The three `OTEL_LOG_*` vars unlock tool details, file diff content (needed for the Files tab), and your typed prompt. If `settings.json` already exists, merge the `env` block; do not replace the whole file.

---

### Codex

The CLI and VS Code extension both read the same file. Add an `[otel]` section:

- **macOS/Linux:** `~/.codex/config.toml`
- **Windows:** `%USERPROFILE%\.codex\config.toml`
- **`CODEX_HOME` set:** `$CODEX_HOME/config.toml`

```toml
[otel]
log_user_prompt = true
exporter = { otlp-http = { endpoint = "http://localhost:4318", protocol = "json" } }
trace_exporter = { otlp-http = { endpoint = "http://localhost:4318", protocol = "json" } }
```

`log_user_prompt = true` includes your typed prompt; without it traces show `[trace in progress]`. `exporter` sends log events; `trace_exporter` sends trace spans. Both point at the same endpoint. If `config.toml` already has an `[otel]` section, add only the missing keys.

## Local Mode Options

TraceRoost runs as a local web server outside VS Code, useful for CI, remote machines, or when you prefer a browser tab over the VS Code sidebar.

### Native process (terminal)

Runs directly on your machine, with no Docker required. Gives the server full access to the local filesystem, which is required for log file ingestion. Quick-start commands are in [Ways to Run](#local-otel-and-log-files) above. On a computer with a desktop, the [desktop app](#desktop-app-macos-linux-windows) runs this same server for you; from a terminal, install it as the [background service](#background-service-macos--windows--linux) so it keeps running.

Environment variables (the first five predate the `TRACEROOST_` prefix and keep their unprefixed names). A terminal run also takes the common ones as flags (`traceroost --ui-port 3100 --otlp-port 4400 --mcp-port 4401 --data-dir <path> --no-open`), and a flag wins over its variable; `traceroost --help` lists both:

| Variable | Default | Description |
| --- | --- | --- |
| `OTLP_PORT` | `4318` | OTLP HTTP receiver port |
| `UI_PORT` | `4315` | Dashboard port. While set, it overrides the port saved in Settings → Dashboard port (see [Moving the dashboard to another port](#moving-the-dashboard-to-another-port)) |
| `MCP_PORT` | `4316` | MCP endpoint for Claude Code and other MCP-compatible agents |
| `DATA_DIR` | `~/.traceroost` | Directory for persistent span data |
| `BIND_HOST` | `127.0.0.1` | Set to `0.0.0.0` for LAN access; the access token then becomes mandatory on the dashboard, OTLP and MCP ports (see below) |
| `TRACEROOST_NO_OPEN` | unset | Set to `1` so a terminal run doesn't open the dashboard in your browser (same as `--no-open`) |
| `TRACEROOST_MAX_SPANS` | `50000` | Cap on in-memory/persisted spans; oldest spans are dropped once exceeded |
| `TRACEROOST_NO_AUTOCONFIG` | unset | Set to `1` to leave every agent's configuration untouched (no auto-configure on startup, and the **Set up agents** button reports that it's disabled) |
| `TRACEROOST_NO_UPDATE_CHECK` | unset | Set to `1` to stop the standalone server, npx, service and Docker builds from checking registry.npmjs.org for a newer version (the check sends nothing from your traces or settings) |
| `TRACEROOST_BUDGET_CAP_USD` | unset | Per-trace dollar cap for the **Budget Overrun** signal; the signal is off until this is set (also read by the VS Code extension from its environment) |
| `TRACEROOST_LOG_LEVEL` | `info` | Set to `debug` for routine per-tick detail: forwarding and trace-manifest counts, and one `Ingested N spans` line per OTLP payload, which are quiet at `info` (also read by the VS Code extension; its output goes to the TraceRoost output channel) |

**`.env` files and the data directory.** Development builds (`pnpm run local`) load a `.env`
from the current directory; released builds (`npx traceroost`, the background service, Docker)
never do; use environment variables or `~/.traceroost/config.json`. Everything under
`~/.traceroost` is owner-only (`0600` files in a `0700` directory), and a store that fails to load
is kept aside as `*.corrupt-<timestamp>` rather than overwritten. The standalone server keeps 90
days of log-sourced traces by default (`sessionRetentionDays` in `config.json`, or
`traceroost service install --retention-days N`; `0` keeps everything).

**LAN mode / security.** On the default `127.0.0.1` bind only processes on your machine can connect,
so no token is required; the servers still refuse requests from web pages (a foreign `Origin`
header, a DNS-rebinding `Host`, or an OTLP body sent as `text/plain`/form data). With
`BIND_HOST=0.0.0.0` (or `::`) any `Host` name is accepted (LAN IP, hostname, Docker service name),
and every request instead needs the bearer token from `~/.traceroost/config.json` (`authToken`).
An interactive run prints it with the dashboard URL; the background service prints the URL with
`?token=<token>` instead, so the token never lands in `service.log`; read it from `config.json` or
`traceroost service status`. Browsers: open `http://<host>:4315/?token=<token>` once (a cookie keeps
you signed in and the token is dropped from the address bar). Agents: `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>`,
or `scripts/configure-agents.sh --host <host> --token <token>`. MCP clients: send the same
`Authorization: Bearer <token>` header.

**One server per data directory.** Only one TraceRoost server may use a data directory at a time,
since two would overwrite each other's `spans.json`. A second `npx traceroost` / `pnpm run local` on
the same `DATA_DIR` (say, while the background service is running) refuses to start and names the
running one: its pid, its dashboard URL, and how to stop it. To run a second instance on purpose,
give it its own data directory and ports, e.g.
`DATA_DIR=~/traceroost-2 UI_PORT=3001 OTLP_PORT=4319 MCP_PORT=4320 npx traceroost@latest`. The lock
(`<data dir>/server.lock`) is removed when the server exits; one left by a crash is taken over
automatically on the next start. The background service, if blocked this way, waits and starts as
soon as the other server stops. The VS Code extension keeps its own data and isn't affected.

The local server and the VS Code extension default to the same OTLP port. Both can run: whichever
starts second moves to the next free port (a running standalone server is the one that sets your agents' port; see [Manual Configuration](#manual-configuration)). To pin
the standalone server's ports instead:

```bash
OTLP_PORT=4319 UI_PORT=4400 npx traceroost@latest
```

### Background Service (macOS / Windows / Linux)

> **If TraceRoost isn't running, incoming OTel data is lost.** Agents don't queue or retry failed
> exports, so a closed terminal, a closed laptop lid or a reboot leaves a gap in your trace history.
> A background service starts at login and keeps running without a terminal.

```bash
# One command; works whether or not traceroost is already installed globally
npx traceroost@latest service install

traceroost service status      # check whether it's running and reachable
traceroost service logs        # print the service's log file
traceroost service logs --follow
traceroost service stop        # stop it
traceroost service start       # start it again
traceroost service restart     # stop + start
traceroost service update      # upgrade to the latest version and restart on it
traceroost service uninstall   # remove it (your data in ~/.traceroost is untouched)
```

Once the service answers, `service install` opens the dashboard in your browser (skip it with
`--no-open` or `TRACEROOST_NO_OPEN=1`; it never opens over SSH or without a display). The service
itself never opens a browser, so nothing pops up at login. On the default `127.0.0.1` the
dashboard URL has no token: none is needed on loopback.

`service install` fetches the latest `traceroost` from npm before it writes the service definition, so re-running it is also how you upgrade. If the download can't happen (offline, npm unreachable), it says so and installs the service on the version already present rather than failing.

> **The running service does not auto-update.** It keeps the installed version until you run `traceroost service update` (or re-run `service install`); either pulls the latest `traceroost` from npm and restarts the service on it.

`service install` uses whichever OS-native mechanism fits your platform, all installed per-user
with no admin/root privileges required:

| Platform | Mechanism |
| --- | --- |
| macOS | `launchd` LaunchAgent: starts at login, restarts automatically if it crashes |
| Linux | `systemd --user` unit: starts at login; add `loginctl enable-linger $USER` if you want it to keep running even when logged out (e.g. a headless box) |
| Windows | Scheduled Task at logon: starts when you log in. (Windows has no simple no-admin equivalent to launchd/systemd's crash-restart; a true Windows Service is a heavier install requiring elevation and wasn't worth the extra friction for a per-user local tool) |

Ports, bind host and data directory can be customized at install time (`--ui-port`, `--otlp-port`,
`--mcp-port`, `--bind-host`, `--data-dir`), and are remembered across restarts in
`~/.traceroost/config.json`. Re-running `service install` (or upgrading) keeps them: a flag changes
only its own setting, and the command prints what it kept:

```bash
traceroost service install --ui-port 3001 --otlp-port 4319 --data-dir ~/traceroost-data --retention-days 90
```

To change the dashboard port of a service that is already installed, re-run
`traceroost service install --ui-port <port>` (only the port changes) or use **Settings → Dashboard
port**, which moves it without a restart. `service install` and `service status` print the
dashboard's address with a reminder of both.

Since `npx` always runs from a temporary cache with no stable path to launch from, running
`service install` under `npx` installs `traceroost` globally first (equivalent to
`npm install -g traceroost@latest`) so the service definition has something fixed to
point at.

**Installed with Homebrew?** The same commands work, through `brew` instead of npm:

```bash
brew install traceroost/tap/traceroost
traceroost service install     # runs `brew upgrade traceroost` first, then installs the service
traceroost service update      # `brew upgrade traceroost`, then restarts the service on it
traceroost service install --ui-port <port>   # another dashboard port (4315 by default)
```

Switching from npm is automatic: the Homebrew copy takes over the `traceroost` command, and
`traceroost service install` moves the background service onto it. The other way round,
`npx traceroost@latest service install` on a machine that has the Homebrew copy uses that copy
instead of installing a second one.

The service points at Homebrew's version-independent paths (`$(brew --prefix)/opt/traceroost`
and `$(brew --prefix)/opt/node`), so a plain `brew upgrade` never breaks it; run
`traceroost service restart` afterwards to switch the running service to the new version.
TraceRoost manages its own service, so don't also start it with `brew services`.

### Headless forwarder (servers, VMs, SSH-only boxes)

A machine with no desktop (a Linux server, a dev VM, a box you only reach over SSH) can collect
its agents' traces and forward them to a TraceRoost Cloud org with nothing but a terminal. It's the
same background service as above; nothing on it needs a browser. Forwarding needs the **full**
edition (see [Editions](#editions)), which every released build has been since 1.0.0.

```bash
# 1. Run TraceRoost as a background service (never opens a browser over SSH or without a display)
npx traceroost@latest service install --no-open

# Linux: keep the service running while you're logged out
loginctl enable-linger $USER

# 2. Link this machine to your org. Over SSH or without a display this prints a URL and a code:
#    approve it from your laptop or phone. (--device / --browser force either flow.)
traceroost org link

# 3. Check it's forwarding
traceroost org status    # linked org, queue depth, last trace sent
traceroost org verify    # local trace count vs what the cloud has from this machine
traceroost service logs --follow
```

The running service starts forwarding as soon as the link completes, with no restart needed. Agents on
the box send to it as usual (`service install` asks once whether to set up Claude Code, Codex and
Copilot; answer from the same terminal). `traceroost org leave` stops forwarding and deletes the
local credential, even offline. The credential is an owner-only (0600) file,
`~/.traceroost/team.json`, so it works without an OS keychain or a logged-in desktop session.

### Moving the dashboard to another port

The standalone dashboard and the desktop app use port 4315 by default. Installs from before
1.0.0 used 3000, which is also the default for Next.js, Rails, Express and many other dev
servers, so an upgrade moves them to 4315 once, the next time TraceRoost starts, and says so in
its output and log. Two kinds of install stay on 3000: one reachable beyond this machine
(`--bind-host`), and Docker, where 3000 is the port inside the container. If you put the dashboard
back on 3000 afterwards, it stays there. To move TraceRoost to another port:

- **Settings → Dashboard port** (gear icon in the dashboard): enter a port and click **Change**. The
  dashboard moves straight away, without a restart, and the page follows it with your preferences.
  **Reset to 4315** moves it to the default.
- **Background service (npm or Homebrew):** `traceroost service install --ui-port 3100`. Only the
  port changes; every other setting is kept.
- **For a single run:** `npx traceroost@latest --ui-port 3100`, or `traceroost --ui-port 3100` for
  a global or Homebrew install (`UI_PORT=3100` does the same). While a run's port comes from the
  flag, Settings can't change it for that run.

Agents aren't affected: they send to the OTLP port (4318) and use the MCP port (4316), which stay
the same. Bookmarks to the old address stop working. In Docker the port is the `-p <port>:3000`
mapping on `docker run`.

### Projects in OneDrive, Dropbox, Google Drive or Box (macOS)

TraceRoost never scans your disk, but it follows each agent session into its project folder to run
`git` (did the change get committed or merged, which repo is it) and read a few files (CLAUDE.md,
AGENTS.md, package.json). On macOS, a folder under `~/Library/CloudStorage/` (OneDrive, Dropbox,
Google Drive, Box) makes macOS ask *"TraceRoost.app" wants to access files managed by "OneDrive -
…"* the first time anything touches it. With OneDrive's Desktop & Documents backup on, `~/Desktop`
and `~/Documents` live there too.

So the desktop app, `npx traceroost` and the background service leave those folders alone by
default. Traces from such projects still appear (they come from the agents' own logs), but
without a git outcome, AI attribution and turnover, the repo name from git, or instruction-file
checks; those read as not available, the same as for a folder that isn't a git repository. The
server log says once per provider which one it skipped. To include them, turn on **Settings →
Projects in cloud storage** (gear icon, macOS only), or add `"readCloudStorageProjects": true` to
`~/.traceroost/config.json` and restart; macOS then asks once, and your answer sticks. iCloud Drive
(`~/Library/Mobile Documents`) never asks and is always read. The VS Code extension isn't
affected: VS Code already has access to the folders you open in it.

### Docker (OTel only)

Quick-start commands, and what Docker can't do, are in [Ways to Run](#docker-otel-only). Additional options:

**LAN-accessible:** exposes the dashboard to other devices on your network:

```bash
docker run --pull=always -p 4315:3000 -p 4318:4318 -v ~/.traceroost:/data traceroost/traceroost
```

Other devices then open `http://<your-ip>:4315/?token=<token>` and point agents at
`http://<your-ip>:4318` with the token (see [token](#docker-otel-only) above). Add `-p 4316:4316`
to expose the MCP endpoint too.

**Custom ports:** if `4318` is already in use by the VS Code extension:

```bash
docker run --pull=always -p 127.0.0.1:3001:3000 -p 127.0.0.1:4319:4318 \
  -v ~/.traceroost:/data \
  traceroost/traceroost
```

Then point your agents at `http://localhost:4319` and open <http://localhost:3001>.

Mounting `~/.traceroost` shares that data directory with any native TraceRoost server on the host,
and [only one server may use a data directory](#native-process-terminal): the
container refuses to start while the host's background service or `npx traceroost` holds it (and
vice versa). Stop that one first, or mount a different directory. A container that was killed
rather than stopped (`docker rm -f`, a crash) leaves its lock behind; since a new container has a
new hostname, that lock is taken over 90 seconds after its last heartbeat; `docker stop` releases
it at once.

### Node.js (from source)

Requires Node.js 22+ and this repository cloned locally.

```bash
pnpm install
pnpm run local
```

### Editions

TraceRoost is built in two editions from the same source:

- **core:** everything in this README: the dashboard, log/OTel ingestion, the MCP server, the
  Advisor, and the local CLI analysis (`find`, `trace`, `patterns`, `churn`, `advise`). It
  contains **no** TraceRoost Cloud (org link + upload) code at all: not disabled, not built in.
  Released builds (VSIX, npm, Docker, the desktop app) were core through 0.21.0; since 1.0.0 they
  are full.
- **full:** core plus TraceRoost Cloud: the Org panel, `traceroost org` / `--explain-payload` /
  `cluster`, and forwarding hashed rollups to a linked org (see
  [CLOUD_ARCHITECTURE.md](CLOUD_ARCHITECTURE.md)). A rollup carries counts, enums, hashes and
  times only, including each session's language id and its files-changed / lines-added /
  lines-removed counts, never a path or file content; `--explain-payload` prints exactly what is sent. A from-source `pnpm run local` or `F5` builds
  this edition.

`node esbuild.js --edition=core` builds core; the default is full. See
[CONTRIBUTING.md](CONTRIBUTING.md#editions) for how the split is enforced.

## Network

Your trace data stays on your machine. The one outbound request TraceRoost makes on its own is an
update check: the standalone server (`npx traceroost`, the background service, Docker and the
desktop app's built-in collector) asks
`registry.npmjs.org` for the latest `traceroost` version at startup and every 8 hours, so the
dashboard can tell you when a newer release is out. It sends nothing from your traces or
settings; it's a plain request for the public package's latest version, so npm sees only what
any web request shows: your IP address and a generic Node.js user agent. Set
`TRACEROOST_NO_UPDATE_CHECK=1` to turn it off.

## Why TraceRoost runs on your machine

Your agents send TraceRoost what it shows you, including your prompts, tool output and file diffs
(the agent setup turns those on: `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_CONTENT` and Codex's
`log_user_prompt`). They send it over plain HTTP (OTLP `http/json`) to `http://localhost:4318`.
That traffic isn't encrypted, and on the default `127.0.0.1` address it isn't authenticated
either: the receiver, the dashboard and the MCP endpoint need no token there. That is safe because
nothing outside your computer can reach `127.0.0.1`, and the servers refuse requests from web pages
open in your browser (a foreign `Origin` or `Host` header, or an OTLP body sent as `text/plain` or
form data). So TraceRoost belongs on the same computer as your agents, which is how the desktop
app, the background service and the VS Code extension all run it.

Binding it beyond loopback (`BIND_HOST=0.0.0.0`, as the Docker image does inside its container)
makes the access token mandatory on every request, but the token and your traces still cross the
network unencrypted, because TraceRoost has no HTTPS option. Do that only on a network you trust.
To send from another machine without that, keep TraceRoost on its default address and forward the
port over SSH from the agents' machine: `ssh -N -L 4318:localhost:4318 <user>@<traceroost-host>`,
then point the agents at `http://localhost:4318` as usual.

The one path that leaves your computer is [TraceRoost Cloud](#for-teams-traceroost-cloud), and only
once you link it: it sends hashed rollups (counts, timings and hashes, never prompts or code) over
HTTPS with this machine's own credential ([CLOUD_ARCHITECTURE.md](CLOUD_ARCHITECTURE.md)).

## Uninstall

**Remove TraceRoost itself:**

- **VS Code extension:** uninstall it from the Extensions view, or run
  `code --uninstall-extension agentlens.agentlens-dashboard`.
- **Background service:** `traceroost service uninstall` removes the launchd / systemd / Scheduled
  Task definition (your data is left alone). `service install` under `npx` also installed
  `traceroost` globally; remove that with `npm uninstall -g traceroost` (or, for a Homebrew
  install, `brew uninstall traceroost`).
- **Docker:** stop and remove the container (`docker rm -f <container>`) and, if you like, the
  image (`docker rmi traceroost/traceroost`).

**Remove its data:** delete `~/.traceroost`. The standalone server's `config.json` (ports, access
token) always lives there, even when you pointed `DATA_DIR` / `--data-dir` somewhere else. If you
did, delete that data directory too: it holds the trace database, the service's logs
(`<data dir>/logs`) and, if you turned them on, the standalone server's automation prompts files
(`traceroost-prompts-*.md`). The VS Code extension writes its prompts files to your workspace root
instead.

**Remove what auto-configuration wrote into your agents** (skip this if you turned auto-configuration off). Do this *before* removing TraceRoost. `TraceRoost: Remove Agent Setup…` in VS Code, **Remove agent setup** in the dashboard's ⚙ Settings panel, or `traceroost agents remove` in a terminal takes out exactly the keys below, only where they still hold TraceRoost's values in a file whose endpoint is TraceRoost's own (`http://localhost:<port>`). It leaves everything else in the files, records your answer as no so nothing sets the agents up again, and says which files it changed.

To do it by hand, remove the keys in the table below. In Claude Code's `settings.json`, setup also removed four older keys from `"env"` (`OTEL_EXPORTER_OTLP_TRACES_PROTOCOL`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_SEMCONV_STABILITY_OPT_IN` and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`) and a `Stop` hook that earlier versions installed (it printed `~/.traceroost/pending-prompt.txt`). When setup changed a file that already existed, it first saved the original once as `<file>.traceroost.bak` next to it; restoring that undoes everything TraceRoost changed, removed keys and hook included, and anything you changed since.

| Agent | File | What to remove |
| --- | --- | --- |
| **Claude Code** | `~/.claude/settings.json` | Under `"env"`: `CLAUDE_CODE_ENABLE_TELEMETRY`, `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA`, `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT`, `OTEL_LOG_USER_PROMPTS` |
| **Codex** | `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`) | In the `[otel]` table: `log_user_prompt`, `exporter`, `trace_exporter` (or the whole `[otel]` table if TraceRoost added it) |
| **GitHub Copilot** | VS Code user `settings.json`, in each VS Code-family IDE (VS Code, Insiders, Cursor, Windsurf, VSCodium, Trae, Kiro) | `github.copilot.chat.otel.enabled`, `github.copilot.chat.otel.exporterType`, `github.copilot.chat.otel.otlpEndpoint` |

OpenCode, Cursor CLI and Antigravity CLI need no configuration, so there's nothing to remove for them. Restart any
running agents afterwards. Leaving the keys in place is harmless apart from the agents trying to
send telemetry to a port nothing is listening on.

## Automation Prompts File

When an automation threshold is crossed, TraceRoost can write the generated prompt to a markdown file. To act on it automatically, configure your agent to watch or include that file as an input, for example by pointing Claude Code at it via a hook or referencing it in a system prompt. Without that wiring, the file serves as a persistent, reviewable log you can paste from manually. For simpler workflows, leave **Write prompts file** off and use the **Copy Prompt** notification button instead.

### How it works

When **Write prompts file** is enabled for an automation rule, each trigger appends a timestamped entry to an agent-specific file:

| Agent | File written |
| --- | --- |
| Claude Code | `traceroost-prompts-claude.md` |
| GitHub Copilot | `traceroost-prompts-copilot.md` |
| Codex | `traceroost-prompts-codex.md` |
| OpenCode | `traceroost-prompts-opencode.md` |
| Cursor CLI | `traceroost-prompts-cursor.md` |
| Antigravity | `traceroost-prompts-antigravity.md` |

In the VS Code extension, files are written to the workspace root. The standalone server (`npx`, the background service, Docker) writes them to its data directory: `~/.traceroost` unless you set `DATA_DIR` / `--data-dir` (in Docker, `/data`).

Each entry uses this format:

```markdown
## 2026-05-21 14:30:22: Loop Breaker

[TraceRoost Automation: Loop Breaker]

...generated prompt...

---
```

When **Write prompts file** is off (default), triggering an automation shows a notification with a **Copy Prompt** button instead. Click it to copy the prompt to your clipboard, then paste into your agent.

## VS Code Commands

Open the VS Code Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) and search for **TraceRoost**:

| Command | Description |
| ------- | ----------- |
| `TraceRoost: Open Dashboard` | Open the full dashboard in an editor panel |
| `TraceRoost: Set Up Agents…` | Set up Claude Code, Codex and Copilot to send live traces here: the way back in if you chose **Don't set up**, or to write TraceRoost's settings for all of them again. Running it counts as your yes |
| `TraceRoost: Remove Agent Setup…` | Take out only the settings TraceRoost added to Claude Code, Codex and Copilot (listed in a confirmation first), and stop setting agents up. Settings that send to a different collector are left alone. Same as `traceroost agents remove` |
| `TraceRoost: Export Traces…` | Open the dashboard's Export panel for the traces that match its current filters |
| `TraceRoost: Import Traces…` | Open the dashboard's Import panel to load a TraceRoost JSON export |
| `TraceRoost: Export Live OTel Spans (debug)` | Write the raw OTel spans this window's collector currently holds in memory to JSON, one file per agent and endpoint (`export_<agent>_<endpoint>_<timestamp>.json`); you choose where (a save dialog for one file, a folder for several). Includes prompts and tool output. The dashboard's **Export…** exports per-trace summaries instead |
| `TraceRoost: Export Live OTel Spans, Redacted (debug)` | Same, with prompt text, tool inputs, tool results, and PII attributes replaced with `[redacted]` (`export_redacted_…`) |
| `TraceRoost: Show Storage Stats` | Report local database size, blob storage size, trace count, date range, and current retention setting to the Output panel |
| `TraceRoost: Dump Span Attributes (debug)` | Debugging aid: print the span names and attributes in the live window (one example per Codex span type, the last few Claude spans) to the Output panel. Listed in the Command Palette only when VS Code was started with `TRACEROOST_LOG_LEVEL=debug` |

The **full** edition (see [Editions](#editions)) adds `TraceRoost: Link This Machine to an Org (Cloud)`, `TraceRoost: Org Link Status (Cloud)` and `TraceRoost: Unlink (Cloud)`; released builds are the core edition and don't include them.

## Extension Settings

| Setting | Default | Description |
| ------- | ------- | ----------- |
| `traceRoost.otlpPort` | `4318` | Local port for the OTLP trace receiver (1024–65535) |
| `traceRoost.enableOtelIngestion` | `true` | Accept incoming OTel span data. The OTLP server keeps listening on `traceRoost.otlpPort` regardless; disabling this silently drops received payloads without storing them. |
| `traceRoost.enableLogIngestion` | `true` | Read local log files and databases from Claude Code, Codex, Copilot CLI, Copilot Chat, OpenCode, Cursor CLI, and Antigravity CLI. Disable if you only want OTel data. |
| `traceRoost.autoConfigureAgents` | `true` | Offer to set up Claude Code, Codex, and Copilot (asked once; see [Manual Configuration](#manual-configuration)), and once you say yes, keep TraceRoost's port in their OTel settings current each time it starts (a setting you removed stays removed). Disabling leaves your agents' configuration untouched on startup; run `TraceRoost: Set Up Agents…` (or use **Set up agents** in the dashboard's ⚙ Settings panel) for a one-off apply, or configure OTel manually (see [Manual Configuration](#manual-configuration)). Without OTel, Codex and Copilot CLI traces have little to show: their log files carry only aggregate totals, no per-turn tool calls or responses. |
| `traceRoost.showPlanLimits` | `false` | Show plan-limit readings (Analytics › Cost, the Traces Limit column, Advisor limit points, plan-limit alerts and the sidebar card). Off by default because the readings are approximate. |
| `traceRoost.enableMcpServer` | `true` | Start the TraceRoost MCP server so Claude Code and other MCP-compatible agents can query your trace history. |
| `traceRoost.mcpPort` | `4316` | Local port for the TraceRoost MCP server (1024–65535; when `traceRoost.enableMcpServer` is true) |
| `traceRoost.sessionRetentionDays` | `90` | How many days to keep trace history in the local database (pruned on activation and every 24 hours) |

## AI Usage Disclosure

TraceRoost was built primarily with [Claude](https://www.anthropic.com/claude). Thank you to Anthropic for building tools that make projects like this possible.

## License

MIT, except the `src/cloud/`, `src/test/cloud/`, `media/src/cloud/`, and
`standalone/cloud/` directories (the org/cloud client, under the Business Source
License 1.1); see [NOTICE.md](NOTICE.md).

The open source packages bundled into TraceRoost, with their licenses, are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Disclaimer

TraceRoost is an independent project (MIT-licensed apart from its TraceRoost Cloud connector, which only the full edition includes; see [License](#license)) and is not affiliated with, endorsed by, or associated with GitHub, Inc. or Microsoft Corporation (GitHub Copilot, Visual Studio Code); Anthropic, PBC (Claude / Claude Code); OpenAI, LLC (Codex CLI); Anysphere, Inc. (Cursor / Cursor CLI); Google LLC (Antigravity / Antigravity CLI); the OpenCode project (OpenCode); or the makers of the other editors named here (Windsurf, Kiro, Trae, VSCodium). All product names, trademarks, and registered trademarks are the property of their respective owners. TraceRoost works with these products through their telemetry settings (which it can set up for you, after asking), the log files, databases and caches they write locally on your machine, and the instruction files (CLAUDE.md, AGENTS.md and the like) you choose to apply suggestions to.

**Third-party changes.** TraceRoost depends on log formats, telemetry, pricing, and plan-limit information controlled by third-party vendors, including Anthropic, OpenAI, GitHub/Microsoft, Cursor, and OpenCode. These vendors may change, deprecate, or remove their products, APIs, log formats, telemetry, pricing, or usage limits at any time, without notice. Such upstream changes are outside the control of TraceRoost and its maintainers, and may cause TraceRoost to show incomplete, inaccurate, or missing data, or to stop working in whole or in part. TraceRoost and its maintainers are not responsible or liable for any impact of those changes, including on costs, charges, rate limits, quotas, or decisions made based on data TraceRoost reports. TraceRoost is provided "as is", without warranty of any kind, as stated in its [license](#license).
