<h1>
  <img src="media/brand/wordmark-mid.png" alt="TraceRoost" height="40">
</h1>

> **Note:** AgentLens is now **TraceRoost**. Already using AgentLens? See [Upgrading from AgentLens](#upgrading-from-agentlens).

[![CI](https://github.com/traceroost/core/actions/workflows/ci.yml/badge.svg)](https://github.com/traceroost/core/actions/workflows/ci.yml)
[![E2E](https://github.com/traceroost/core/actions/workflows/windows-e2e.yml/badge.svg)](https://github.com/traceroost/core/actions/workflows/windows-e2e.yml)
[![License](https://img.shields.io/github/license/traceroost/core)](LICENSE)

![TraceRoost dashboard showing OTel traces, live run monitoring, and agent observability charts](https://static.traceroost.com/demo.18658a7f2698.gif)

**Are you flying blind with your AI coding agents?** If you aren't collecting telemetry from them, you are. TraceRoost is local monitoring and observability for agentic AI coding tools: it shows what's actually happening inside each run, and what to tune to get the same work done faster and for less. It keeps your traces on your machine and uploads nothing unless you link it to [TraceRoost Cloud](#for-teams-traceroost-cloud).

TraceRoost supports **Claude Code, Codex, GitHub Copilot, OpenCode, Cursor CLI**, and, as best effort, **Antigravity CLI, Gemini CLI and Cline**. It receives **OpenTelemetry traces** from Claude Code, Codex, and GitHub Copilot in real time, giving you span timing, time-to-first-token, per-tool latency, and file diffs. It also reads the **local log files** each agent writes automatically (including OpenCode's **SQLite database**, Cursor CLI's transcript files and Antigravity's transcripts and per-conversation databases) as a zero-config fallback that backfills history from before you set anything up. Both sources appear in one dashboard; OTel takes precedence when available.

Two things it does that a usage dashboard doesn't:

- **Catches agents that are stuck.** Thirteen named signals, ten of them on by default (repeated tool calls, oscillating edits, recurring errors, runaway scope, hallucinated dependencies, unverified test runs, cache waste, and more), each with a correction prompt you can paste straight into the session. [See the full list →](#recommendations--signals)
- **Tells you what to fix in your instructions file.** The Advisor reads across traces and suggests concrete additions to your CLAUDE.md or AGENTS.md, including hot files the agent rediscovers from scratch on every run. [More →](#features)

### For teams: TraceRoost Cloud

Each developer links their TraceRoost to a shared org on [TraceRoost Cloud](https://traceroost.com), and you see the whole team in one place: what your coding agents cost by developer, agent, model and repo, whether each change to your instruction files made the work cheaper and smoother, and the Advisor across everyone's traces. **Free for up to 2 developers, every feature, no card**; more developers are a paid seat each ([pricing](https://traceroost.com/pricing)). Linked machines send per-trace counts, timings and hashed IDs, plus each repo's name if you agree, never your code, prompts or file names ([exactly what's sent](https://traceroost.com/privacy)). To link, click the cloud icon in the dashboard's top bar.

**Quick start: the desktop app is the recommended way to run TraceRoost.** TraceRoost records live traces only while it is running: agents send their telemetry once and don't queue or retry, so anything they send while TraceRoost is closed is lost. The desktop app keeps collecting in the background behind its menu bar or tray icon after you close its window. The first time it is collecting, it asks whether to keep collecting after a restart: Turn On switches on **Launch at Login**, so it also starts with your computer.

| Way to run | Get it | Then |
| --- | --- | --- |
| **Desktop app** (recommended; macOS, Linux, Windows; no Node.js needed) | [Download from the latest release](https://github.com/traceroost/core/releases/latest) | Open TraceRoost like any other app, and say Turn On when it asks to keep collecting after a restart (or turn on **Launch at Login** in its menu bar or tray menu) |
| **VS Code extension** (also Cursor, Windsurf, VSCodium, …) | [Install from the Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlens.agentlens-dashboard) or [Open VSX](https://open-vsx.org/extension/agentlens/agentlens-dashboard) (Cursor, Windsurf, VSCodium) | Open the **TraceRoost** view in the Activity Bar, then its graph icon (or **TraceRoost: Open Dashboard**) for the full dashboard. It collects only while your editor is open |
| **Terminal** (servers, VMs and SSH-only boxes, or if you prefer a terminal; Node.js 22+, or Homebrew on macOS/Linux) | `npx traceroost@latest`, or `brew install traceroost/tap/traceroost`, then `traceroost` | The dashboard opens at <http://localhost:4315> (another port: add `--ui-port <port>`; [more](#moving-the-dashboard-to-another-port)). Install it as a background service, below |

Each one asks before it sets your agents up. Say yes (**Set up agents**), so your agents send their telemetry to TraceRoost on this computer. History appears immediately; restart your agents for live traces.

Run TraceRoost on the same computer as your agents. They send it their prompts, tool output and file diffs over plain HTTP, unencrypted and, on the default address, with no password, which is safe only because nothing outside your computer can reach it. [Why TraceRoost runs on your machine](#why-traceroost-runs-on-your-machine) explains this.

**Keep it running** (terminal installs). A terminal run stops when you close the terminal, and if TraceRoost isn't running when an agent sends OTel data, that data has nowhere to go and is lost, no retry. Install it as a background service that starts at login instead (the recommended way to run it from a terminal):

```bash
npx traceroost@latest service install     # with Homebrew: traceroost service install
```

Manage it later with `traceroost service status`, `service stop`, `service uninstall`, etc. See [Ways to Run](#ways-to-run) below to customize ports/data directory. Does a dev server of yours need the dashboard's port? [Move the dashboard](#moving-the-dashboard-to-another-port) in one step.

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
    - [Gemini CLI and Cline](#gemini-cli-and-cline)
- [Cost Estimation](#cost-estimation)
- [Exporting and Importing Trace Data](#exporting-and-importing-trace-data)
  - [Export](#export)
  - [Import](#import)
- [Recommendations \& Signals](#recommendations--signals)
- [Ways to Run](#ways-to-run)
  - [Desktop app (macOS, Linux, Windows)](#desktop-app-macos-linux-windows)
  - [VS Code Extension (OTel and log files)](#vs-code-extension-otel-and-log-files)
  - [Local (OTel and log files)](#local-otel-and-log-files)
  - [Background Service (macOS / Windows / Linux)](#background-service-macos--windows--linux)
  - [Headless forwarder (servers, VMs, SSH-only boxes)](#headless-forwarder-servers-vms-ssh-only-boxes)
  - [Configuring agents with the setup scripts](#configuring-agents-with-the-setup-scripts)
  - [Moving the dashboard to another port](#moving-the-dashboard-to-another-port)
  - [Projects in OneDrive, Dropbox, Google Drive or Box (macOS)](#projects-in-onedrive-dropbox-google-drive-or-box-macos)
  - [Settings and environment variables](#settings-and-environment-variables)
  - [Docker (not recommended)](#docker-not-recommended)
- [Manual Configuration](#manual-configuration)
  - [GitHub Copilot](#github-copilot-1)
  - [Claude Code](#claude-code-1)
  - [Codex](#codex)
- [Upgrading from AgentLens](#upgrading-from-agentlens)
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

- **OpenTelemetry collection:** a built-in receiver for live traces from Copilot, Claude Code and Codex, set up for you once you say yes
- **Log file ingestion:** reads the logs and databases each agent already writes, so past history appears with no setup (not in Docker)
- **Traces table:** every trace with its span waterfall, tool flow and changed files, filterable by agent, language, repo, git outcome and more
- **Files changed and git outcome:** before/after diffs per file, and whether each change was merged, committed or left uncommitted
- **Language and change size:** each trace's main language, and the lines the agent added and removed
- **One-shot rate:** how often edited files were right on the first pass
- **Analytics:** cost, output (including cost per landed trace by agent and model), efficiency and a side-by-side comparison of agents over any time range
- **Advisor:** the biggest ways to spend less, ready-to-paste additions to CLAUDE.md or AGENTS.md, and whether each change you applied worked
- **Plan limits:** how full your Claude or ChatGPT plan's 5-hour and weekly windows are (off by default, because the readings are approximate)
- **Cost estimation:** estimated cost per trace and model for the agents that record token counts
- **Signals, alerts and automations:** context bloat, redundant tool calls, cache waste and thirteen signals with suggested prompts, plus threshold alerts and automatic correction prompts
- **Export and import:** filtered traces as JSON, CSV or Markdown, and import of a TraceRoost JSON export
- **MCP server:** lets Claude Code (or any MCP agent) query your own trace history before it starts a task. Register it with `claude mcp add --transport http --scope user traceroost http://localhost:4316/mcp`

## Data Sources

A **trace** is one prompt-to-response cycle of an agent. A turn is a single, complete unit of back-and-forth communication with a large language model: one input message and its corresponding response. In TraceRoost that is one LLM call, so a trace can contain many turns; the Traces table's Turns column counts them.

TraceRoost collects data from two independent sources per agent. Each trace row shows a badge (**OTel** or **Log**) indicating where its data came from. If both capture the same trace, OTel always wins and the badge upgrades automatically.

### OpenTelemetry traces (primary source)

The VS Code extension runs a built-in OTel HTTP receiver on port `4318` and, once you say yes, configures each agent to send to it. The native process and Docker modes also expose the same receiver. OTel data is the richest source: real-time span timing, time-to-first-token, per-tool latency, loop detection signals, file diff content, and streaming speed. Traces from OTel show an **OTel** badge.

See [Manual Configuration](#manual-configuration) for the specific settings each agent needs. OTel is the only data source available in Docker mode.

### Log file ingestion (fallback source, VS Code-family IDEs and native process only)

TraceRoost also reads the local log files that Claude Code, Codex, GitHub Copilot (Copilot CLI and Copilot Chat), OpenCode, Cursor CLI, Antigravity CLI, Gemini CLI and Cline write automatically to your home directory. This requires no configuration and backfills trace history that predates OTel setup. Log-sourced traces show a **Log** badge. **Not available in Docker mode:** the container cannot access host log directories without explicit volume mounts for every agent path.

| Agent | Log file location (Mac/Linux) | Windows |
| --- | --- | --- |
| **Claude Code** | `~/.claude/projects/<project>/<session>.jsonl` | `%USERPROFILE%\.claude\projects\...` (also `%APPDATA%\Claude\projects\...`) |
| **Codex CLI** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, and `~/.codex/archived_sessions/` (where Codex 0.167+ moves a finished session) | `%USERPROFILE%\.codex\sessions\...`, `%USERPROFILE%\.codex\archived_sessions\...` |
| **Copilot CLI** | `~/.copilot/session-state/<session>/events.jsonl` | `%USERPROFILE%\.copilot\session-state\...` |
| **Copilot Chat** | `~/Library/Application Support/<IDE>/User/workspaceStorage/…/chatSessions/` (and `…/User/globalStorage/emptyWindowChatSessions/` for windows with no folder open) | `%APPDATA%\<IDE>\User\workspaceStorage\…\chatSessions\` (and `…\User\globalStorage\emptyWindowChatSessions\`) |
| **OpenCode** | `~/.local/share/opencode/opencode.db` (SQLite) | `%APPDATA%\opencode\opencode.db` |
| **Cursor CLI** (`cursor-agent`) | `~/.cursor/projects/<workspace>/agent-transcripts/<session>/<session>.jsonl` | `%APPDATA%\Cursor\projects\...` (unconfirmed) |
| **Antigravity CLI** (`agy`, best effort) | `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`, `~/.gemini/antigravity-cli/conversations/<conversation>.db` (SQLite), `history.jsonl` | `%USERPROFILE%\.gemini\antigravity-cli\...` (unconfirmed) |
| **Gemini CLI** (best effort) | `~/.gemini/tmp/<project hash>/chats/session-*.json` or `.jsonl` | `%USERPROFILE%\.gemini\tmp\...` (unconfirmed) |
| **Cline** (best effort) | `<IDE>/User/globalStorage/saoudrizwan.claude-dev/tasks/<task>/ui_messages.json` (in every VS Code-family IDE), and `~/.cline/data/tasks/` and `~/.cline/data/sessions/` for Cline's CLI | `%APPDATA%\<IDE>\User\globalStorage\saoudrizwan.claude-dev\tasks\...` |
| **Claude Code plan limits** | `~/.claude.json` (only `oauthAccount.accountUuid` and `cachedUsageUtilization` are read; the file's email and project history are not read or stored) | `%USERPROFILE%\.claude.json` |
| **Claude Code MCP servers** | `~/.claude.json` and each repo's `.mcp.json` (only the server names under `mcpServers` are read, never a server's command, URL or environment) | `%USERPROFILE%\.claude.json` |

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
| Gemini CLI | log files | Best effort | none yet |
| Cline | log files | Best effort | none yet |
<!-- support-matrix:end -->

- **Verified:** the real agent runs in CI on every release and nightly, and each release gets a committed fixture. A confirmed format break gets a patch release within 2 working days.
- **Fixture-tested:** committed fixtures and contract tests, and a headless CI run where the agent has one. Breaks are fixed as soon as practical.
- **Best effort:** fixtures captured by hand; checked when a release is noticed. Breaks are fixed as soon as practical. Antigravity is the exception: no real capture exists yet, so it is built from third-party evidence and synthetic fixtures (see [Antigravity CLI](#antigravity-cli)).

When an agent release changes what TraceRoost reads, Settings → **Agents** and a banner on the Traces tab say so for that agent and version, and `traceroost doctor` exits non-zero. **Report this** opens a GitHub issue with only names, counts and key/value-type structure. You see the whole body first, and nothing is sent unless you file it. A new agent is added at *Fixture-tested* or better; Antigravity, Gemini CLI and Cline, added at *Best effort* before any real capture, are the exceptions.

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

#### Gemini CLI and Cline

**Best effort.** Both readers are built from each agent's own source code and synthetic fixtures; no real capture has been checked yet.

- **Gemini CLI** saves each session as `~/.gemini/tmp/<project hash>/chats/session-*.json`, or `session-*.jsonl` in newer versions (a subagent's under `chats/<parent session id>/`). TraceRoost makes one trace per prompt, with the model, token counts (cached input counted as cache reads, tool results sent back to the model as input, thinking as output), tool calls and errors. Each reply is priced at the model that wrote it. The file names no folder, only a hash of it, so the repo is found by matching that hash against the folders above the files the agent touched; a session that touched no file has no repo.
- **Cline** saves each task under its extension storage (or `~/.cline/data/tasks/` for its older CLI). TraceRoost makes one trace per prompt, with token counts including cache writes and reads, tool calls, commands and errors. Each request is priced at the model it names, or else the model the task's `task_metadata.json` gives for that time, and the usage Cline keeps for deleted requests and subagents counts too. The repo comes from the working directory Cline puts in its first request; file paths are made absolute against it. Cline's current CLI saves each session as `~/.cline/data/sessions/<session id>/<session id>.messages.json`, with its subagents' transcripts beside it; TraceRoost reads those too, with the repo from the session's `<session id>.json`, and leaves out the part of a forked session copied from the session it was forked from.

To confirm with a real capture: Gemini CLI's message shapes across versions, Cline's tool names, and both on Windows. Neither sends OTel, so their traces always carry a **Log** badge. Linked to TraceRoost Cloud, they are sent under their own names, and the Advisor doesn't yet write their instruction files (`GEMINI.md`, `.clinerules`).

## Cost Estimation

The **Analytics** tab (Estimated Cost section) shows the dollar cost of Copilot, Claude Code, Codex, and OpenCode traces. Cursor CLI traces aren't included: Cursor CLI stores no token counts or model name, so there is nothing to price. Antigravity traces are priced from the token counts in the conversation's database, at the Gemini rate for the model (its effort suffix dropped); without that database they carry no cost.

**Copilot**, **Claude Code**, **Codex**, and **OpenCode** all use token-based pricing, charging per input/output/cache token at per-model rates. Claude Code is billed against the Anthropic API at standard per-token rates (input, cache write, cache read, output) depending on model (Opus, Sonnet, or Haiku). Codex is billed against the OpenAI API. OpenCode is priced by the model each trace used, including OpenCode Zen's models. A forked OpenCode session counts only what it did after the fork, and calls OpenCode makes through its Claude Agent provider are counted once, from Claude Code's own transcript, when TraceRoost reads it.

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
| **Tool Call Deadlock** | The same tool call (same arguments, same result) ran 30+ times with no file edit in between, other calls in between not resetting the count (critical at 50+); or a 2–5-step tool sequence (run tests → read log → …) repeated 5+ times with no edit (critical at 10+) | Stop the session; tell the agent what the last result said, ask what changed between attempts, and supply the missing stack trace, value or spec. A command whose output changes by itself (a clock, a live log) isn't a loop, so Ignore it |
| **Edit Reverted** | A file's edit is exactly undone by a later edit (critical if that revert was the file's last edit) | State the one final result you want, with priorities, rather than iterating; check whether two tests contradict each other |
| **Repeated Error** | The same error message (temp paths, timestamps and hashes stripped) recurs 3+ times (critical at 5+) | Find the cause yourself and tell the agent what actually exists; after two failed fixes, stop retrying |
| **Ambiguous Success / Escalating Scope** | More LLM + tool steps than a task of that size should take (45 / 110 / 250 by inferred complexity; critical at 2×) | Add a stopping condition and a scope (files, functions); split the task |
| **Context Runaway** | Over 4+ LLM calls, input grows 15,000+ tokens while the output ratio collapses to under 30% of its first value (critical past 50,000) | Stop and start a fresh session from a short summary of what was learned |
| **Chronic Tool Unreliability** (experimental, off by default) | 5+ tool calls and 20%+ of them failed, many different one-off failures (critical at 40%) | Give exact paths, commands, package manager and runtime up front |
| **Context Flooding Risk** (experimental, off by default) | One tool result over 10,000 characters (critical when such results total 300 KB) | Read with line ranges, tighten searches, filter long command output |
| **Fabricated Dependency** | An edit imports a package that is in no package.json or requirements.txt between the file and the workspace root, and not installed | Check the package exists and is spelled right; add it to the manifest if intended |
| **Unverified Submission** | The session's last tool call ran a test or build and it failed (a "0 failed" summary doesn't count), with nothing after it | Re-run the check and fix it before treating the work as done |
| **Redundant Context Reload** | The same file read 3+ times with no write to it in between (critical at 6+) | Have the agent summarize what it knows; paste small stable files into the prompt; split long sessions |
| **Cache Waste** | The trace paid to save its context to the cache again, and the signal names each cause: a call re-saved at least 2,000 tokens and more than 5% of what it sent mid-task (a model's first call doesn't count); a pause longer than the cache keeps a stored copy (1 hour assumed); or under 30% of input read from cache across 2+ calls. Critical at 90,000 re-saved tokens, 3+ such pauses, or under 10% reused | Don't switch model, effort, permission mode or MCP servers mid-task; look for a timestamp stamped into the prompt; work in bursts (on an API key the cache lives 5 minutes unless you choose the 1-hour TTL) |
| **Budget Overrun** | Trace cost exceeds `TRACEROOST_BUDGET_CAP_USD` (critical at 2×; off unless set) | Look for a loop elsewhere in the list; raise the cap if the task needed it |
| **Model Tier Mismatch** (experimental, off by default) | No edits, 3+ tool calls of which 90%+ are read-only, an Opus-class model (above $3/M input; Sonnet doesn't count), under 300 output tokens per call | Send research to a smaller model (a `model: haiku` subagent in Claude Code); keep the premium model for edits. Warning only: a cost tip, not a fault |

Not every signal can fire from every source: most need live OpenTelemetry, and the Help tab's Signals section says for each one which agents' local logs are enough. It also states how well each threshold has been checked against real sessions: some are calibrated, several are still first guesses that have rarely fired. The three whose thresholds no real session has confirmed are off by default; turn them on with the `traceRoost.experimentalSignals` setting in VS Code, or `TRACEROOST_EXPERIMENTAL_SIGNALS=1` elsewhere. Use **Ignore** to dismiss a signal that represents intentional behavior.

### Spend cap (Claude Code)

The signals tell you after the fact. To stop a Claude Code session while it runs, set a spend cap:

```bash
traceroost guard install --stop-at 15 --warn-at 5   # with npx: npx traceroost@latest guard install …
traceroost guard status
traceroost guard uninstall
```

This adds a `PreToolUse` hook to `~/.claude/settings.json` (beside any hooks of your own). Before each tool call it prices the session's transcript, subagents included, with the same rates as the dashboard. Past `--warn-at` you get one notice; past `--stop-at` the tool call is refused and Claude Code tells the agent the cap stopped it, so it wraps up and reports what's left. It runs locally, needs no running server, and lets the call through if it can't read the transcript. Install TraceRoost globally or with Homebrew first: a hook pointing into npx's cache stops working when npm clears it.

## Ways to Run

The [desktop app](#desktop-app-macos-linux-windows) is the recommended way. Whichever you pick,
TraceRoost has to be running when your agents work: they send their telemetry once, and anything
sent while TraceRoost is closed is lost.

### Desktop app (macOS, Linux, Windows)

The same local collector and dashboard as a normal desktop app with a menu bar / tray icon: no terminal and no Node.js to install. Download it from the [latest release](https://github.com/traceroost/core/releases/latest):

| Platform | Download | Notes |
| --- | --- | --- |
| Linux (x64, arm64) | `TraceRoost-<version>-linux-amd64.deb` / `-arm64.deb`, or the `.AppImage` | `sudo apt install ./TraceRoost-*.deb` |
| Windows 10/11 (x64, arm64) | `TraceRoost-<version>-win-x64.exe` / `-win-arm64.exe` (installer) | installs for your user only, no administrator needed. The builds are not code-signed, so SmartScreen warns on first run: **More info → Run anyway** |
| macOS 12+ (Apple Silicon, Intel) | `TraceRoost-<version>-mac-arm64.dmg` / `-mac-x64.dmg` | open the DMG and drag TraceRoost to Applications. The builds are signed and notarized |

It uses the same `~/.traceroost` data and settings as `npx traceroost` and the background service, and uses a running background service instead of starting a second collector. On macOS it doesn't open projects kept in OneDrive, Dropbox, Google Drive or Box unless you turn that on (see [Projects in OneDrive, Dropbox, Google Drive or Box](#projects-in-onedrive-dropbox-google-drive-or-box-macos)). Check a download with the release's `TraceRoost-desktop-<version>-SHA256SUMS`. Details, including uninstalling: [desktop/README.md](desktop/README.md).

**Keep it collecting.** Closing the window doesn't stop TraceRoost: it keeps running behind its menu bar or tray icon (on a Linux desktop with no tray, closing the window asks whether to keep it running). **Launch at Login** in that menu is off until you turn it on, and the app asks once, the first time it is collecting; once it's on, TraceRoost starts with your computer, so it is collecting again after every restart. **Quit** in that menu stops collecting. If a [background service](#background-service-macos--windows--linux) is already running, the app uses it and Quit leaves it running. **Window Size** in that menu sets the dashboard window to Compact (480 by 800, a column beside your editor), Medium (960 by 720) or Large (1280 by 770); you can also drag the window down to 400 by 440, and it reopens at the size you left it.

### VS Code Extension (OTel and log files)

Works in **VS Code, Cursor, Windsurf, VSCodium, Trae and Kiro**.

1. Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlens.agentlens-dashboard) or, in Cursor, Windsurf and VSCodium, from [Open VSX](https://open-vsx.org/extension/agentlens/agentlens-dashboard). It's listed as `agentlens.agentlens-dashboard`; that's TraceRoost (the id was [kept from the rename](#upgrading-from-agentlens)).
2. Open the **TraceRoost** view in the Activity Bar, then its graph icon (or **TraceRoost: Open Dashboard**) for the full dashboard, in a panel inside your editor.
3. Choose **Set up agents** when asked, then restart any running agents. Past history loads from the agents' log files on its own.

The extension collects only while your editor is open. To collect all the time, use the [desktop app](#desktop-app-macos-linux-windows) or the [background service](#background-service-macos--windows--linux); the extension then leaves agent setup to them.

### Local (OTel and log files)

Run it from a terminal (Node.js 22+, or Homebrew, which brings its own Node.js):

```bash
npx traceroost@latest
# or install it
npm install -g traceroost@latest && traceroost
brew install traceroost/tap/traceroost && traceroost
```

The dashboard opens at <http://localhost:4315>, and the receiver agents send to is on port `4318`.
It stops when you close the terminal, so install the background service below to keep it running.
Always include `@latest` with npx: a bare `npx traceroost` reruns whatever version it cached first.

### Background Service (macOS / Windows / Linux)

Starts at login and keeps running without a terminal. Installed per user, no admin rights needed.

```bash
npx traceroost@latest service install     # with Homebrew: traceroost service install

traceroost service status      # is it running and reachable
traceroost service logs        # its log (add --follow to watch)
traceroost service stop | start | restart
traceroost service update      # upgrade to the latest version and restart
traceroost service uninstall   # remove it (your data in ~/.traceroost stays)
```

It uses a `launchd` LaunchAgent on macOS, a `systemd --user` unit on Linux (add
`loginctl enable-linger $USER` to keep it running while you're logged out) and a Scheduled Task at
logon on Windows. It doesn't update itself: run `traceroost service update`. Ports, bind host and
data directory can be set at install time (`--ui-port`, `--otlp-port`, `--mcp-port`, `--bind-host`,
`--data-dir`) and are kept when you reinstall or update. TraceRoost manages its own service, so
don't also start it with `brew services`.

### Headless forwarder (servers, VMs, SSH-only boxes)

A machine with no desktop (a Linux server, a dev VM, a box you only reach over SSH) can collect
its agents' traces and forward them to a TraceRoost Cloud org with nothing but a terminal. It's the
same background service as above; nothing on it needs a browser.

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

### Configuring agents with the setup scripts

Use the included setup scripts to configure agents automatically, or see [Manual Configuration](#manual-configuration) for the manual steps. For a local native run on `127.0.0.1` (the default) no token is needed; for LAN mode or Docker, add the token:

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

### Moving the dashboard to another port

The dashboard is on port 4315 by default. To move it, use **Settings → Dashboard port** in the
dashboard (no restart needed), `traceroost service install --ui-port <port>` for the background
service, or `--ui-port <port>` for a single terminal run. Agents aren't affected: they send to port
4318.

### Projects in OneDrive, Dropbox, Google Drive or Box (macOS)

On macOS, TraceRoost outside VS Code leaves projects in OneDrive, Dropbox, Google
Drive or Box alone, because touching them makes macOS ask for permission. Their traces still show,
without a git outcome or repo name. To include them, turn on **Settings → Projects in cloud
storage**; macOS then asks once.

### Settings and environment variables

Terminal runs take the common settings as flags too (`traceroost --help` lists them); a flag wins
over its variable. Persistent settings live in `~/.traceroost/config.json`.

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
| `TRACEROOST_EXPERIMENTAL_SIGNALS` | unset | `1` shows the experimental signals that are off by default (Chronic Tool Unreliability, Context Flooding Risk, Model Tier Mismatch). The VS Code extension uses its `traceRoost.experimentalSignals` setting instead |
| `TRACEROOST_NO_UPDATE_CHECK` | unset | Set to `1` to stop the standalone server, npx, service and Docker builds from checking registry.npmjs.org for a newer version (the check sends nothing from your traces or settings) |
| `TRACEROOST_BUDGET_CAP_USD` | unset | Per-trace dollar cap for the **Budget Overrun** signal; the signal is off until this is set (also read by the VS Code extension from its environment) |
| `TRACEROOST_LOG_LEVEL` | `info` | Set to `debug` for routine per-tick detail: forwarding and trace-manifest counts, and one `Ingested N spans` line per OTLP payload, which are quiet at `info` (also read by the VS Code extension; its output goes to the TraceRoost output channel) |

**Access from other devices.** On the default `127.0.0.1` only this computer can connect, so no
token is needed. With `BIND_HOST=0.0.0.0` every request needs the token from
`~/.traceroost/config.json` (`authToken`): open `http://<host>:4315/?token=<token>` once in a
browser, and give agents `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token>`. Read
[Why TraceRoost runs on your machine](#why-traceroost-runs-on-your-machine) first.

Only one TraceRoost server can use a data directory at a time; a second one refuses to start and
says which one is running. Log-sourced traces are kept for 90 days by default (`sessionRetentionDays`
in `config.json`, or `service install --retention-days N`; `0` keeps everything).

### Node.js (from source)

Requires Node.js 22+ and this repository cloned locally: `pnpm install`, then `pnpm run local`.

### Docker (not recommended)

> **We don't recommend running TraceRoost in Docker.** Use the [desktop app](#desktop-app-macos-linux-windows), or the [background service](#background-service-macos--windows--linux) on a machine with no desktop. The image is still published for people who need a container, but it leaves out much of what TraceRoost does:

- **No history from your agents' log files.** A container can't read the logs and databases that Claude Code, Codex, Copilot and the other agents write on your computer. It sees only traces sent to it live over OpenTelemetry, and nothing from before it started.
- **Traces sent while it's stopped are lost for good.** It records only while the container runs, and the container stops whenever Docker does, for example when Docker Desktop quits. With no log files to fall back on, those traces never come back.
- **Your data lasts only as long as the container, unless you mount `/data`.** Without `-v`, removing or replacing the container, which is how you update it, throws away your traces, settings and access token.
- **It can't set up your agents.** You configure each one yourself, with the [setup scripts](#configuring-agents-with-the-setup-scripts) and the access token.
- **It can't see your repositories or your agents' settings.** Git outcomes, plan limits, and the Advisor's instruction files, skills, MCP servers and Apply need files on your computer, so they don't work.
- **Every request needs the access token, and updates are manual:** pull the new image and start a new container.

If you still need it:

```bash
# Data kept in ~/.traceroost on the host (Windows: -v "$env:USERPROFILE\.traceroost:/data")
docker run -d --restart unless-stopped --pull=always \
  -p 127.0.0.1:4315:3000 -p 127.0.0.1:4318:4318 \
  -v ~/.traceroost:/data \
  traceroost/traceroost
```

Read the access token with `docker exec <container> cat /data/.traceroost/config.json` (`"authToken"`), open
`http://localhost:4315/?token=<authToken>` once, and give the same token to your agents with the
[setup scripts](#configuring-agents-with-the-setup-scripts) (`--token` / `-Token`). The container and a TraceRoost on the host can't share
one data directory at the same time. Change the host ports in the `-p` mappings if `4315` or `4318`
is taken.

## Manual Configuration

TraceRoost sets up Copilot, Claude Code and Codex for you once you say yes (**Set up agents**), so
you shouldn't need this. It asks first, never touches a setting that already sends to another
collector, and only keeps its own port current after that. **Remove agent setup** in Settings (or
`traceroost agents remove`) takes out only what it added. Docker can't set up your host's agents;
use the [setup scripts](#configuring-agents-with-the-setup-scripts) or the steps below. Replace `4318`
with your port if you changed it.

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

## Upgrading from AgentLens

TraceRoost was renamed from AgentLens because several unrelated projects already used that name. The npm package is `traceroost` and the Docker image is `traceroost/traceroost`. The **VS Code extension kept its marketplace id** (`agentlens.agentlens-dashboard`); only the display name changed, so an installed AgentLens extension updates in place, nothing to reinstall. The old `agentlens-dashboard` npm package and `agentlens/agentlens` image get security fixes only, from the [`agentlens`](https://github.com/traceroost/core/tree/agentlens) branch.

**Still on npx, Docker, or the background service under the old name?** Moving over is a clean break: settings, the local data directory (`~/.traceroost`, previously `~/.agentlens`), and the background service all move to the new name:

1. Remove the old service: `agentlens service uninstall`
2. Install the new one: `npx traceroost@latest service install`
3. Let auto-config rewrite your agents' OTel settings on the next start (or use **Set up agents** in Settings)

Trace history stored under the old `~/.agentlens` directory is not migrated automatically; point `DATA_DIR` (or `service install --data-dir`) at it if you need it.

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

Your agents send TraceRoost your prompts, tool output and file diffs over plain HTTP. That traffic
isn't encrypted, and on the default `127.0.0.1` address it needs no password, which is safe only
because nothing outside your computer can reach that address. So run TraceRoost on the same
computer as your agents.

Opening it to your network (`BIND_HOST=0.0.0.0`) makes the access token mandatory, but the token
and your traces still travel unencrypted, because TraceRoost has no HTTPS option. Do that only on a
network you trust.

The only thing that leaves your computer is what you send to
[TraceRoost Cloud](#for-teams-traceroost-cloud) once you link it: hashed rollups, never prompts or
code, over HTTPS.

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
| Gemini CLI | `traceroost-prompts-gemini.md` |
| Cline | `traceroost-prompts-cline.md` |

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

TraceRoost Cloud adds `TraceRoost: Link This Machine to an Org (Cloud)`, `TraceRoost: Org Link Status (Cloud)` and `TraceRoost: Unlink (Cloud)`.

## Extension Settings

| Setting | Default | Description |
| ------- | ------- | ----------- |
| `traceRoost.otlpPort` | `4318` | Local port for the OTLP trace receiver (1024–65535) |
| `traceRoost.enableOtelIngestion` | `true` | Accept incoming OTel span data. The OTLP server keeps listening on `traceRoost.otlpPort` regardless; disabling this silently drops received payloads without storing them. |
| `traceRoost.enableLogIngestion` | `true` | Read local log files and databases from Claude Code, Codex, Copilot CLI, Copilot Chat, OpenCode, Cursor CLI, Antigravity CLI, Gemini CLI and Cline. Disable if you only want OTel data. |
| `traceRoost.autoConfigureAgents` | `true` | Offer to set up Claude Code, Codex, and Copilot (asked once; see [Manual Configuration](#manual-configuration)), and once you say yes, keep TraceRoost's port in their OTel settings current each time it starts (a setting you removed stays removed). Disabling leaves your agents' configuration untouched on startup; run `TraceRoost: Set Up Agents…` (or use **Set up agents** in the dashboard's ⚙ Settings panel) for a one-off apply, or configure OTel manually (see [Manual Configuration](#manual-configuration)). Without OTel, Codex and Copilot CLI traces have little to show: their log files carry only aggregate totals, no per-turn tool calls or responses. |
| `traceRoost.showPlanLimits` | `false` | Show plan-limit readings (Analytics › Cost, the Traces Limit column, Advisor limit points, plan-limit alerts and the sidebar card). Off by default because the readings are approximate. |
| `traceRoost.experimentalSignals` | `false` | Show the experimental signals whose thresholds no real session has confirmed: Chronic Tool Unreliability, Context Flooding Risk and Model Tier Mismatch. |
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
