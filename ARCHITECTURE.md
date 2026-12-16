# TraceRoost Architecture

TraceRoost is a VS Code extension (and the same code as a standalone server: `npx traceroost`, Docker, or a background service; see §13) that receives OpenTelemetry (OTLP) telemetry from AI coding agents (GitHub Copilot, Claude Code, Codex), reads local agent log files and databases (including OpenCode's SQLite database and Cursor CLI's transcript files), persists everything to a local SQLite database, summarises it into per-run cards, and visualises it in a sidebar and a full dashboard.

> **Naming:** the UI calls one prompt-to-response run a **Trace** (the Traces tab, the Waterfall sub-tab). The codebase predates that and still says `session` throughout: `SessionSummaryCard`, `sessions` table, `session_id`, `listSessions`, the `get_recent_sessions` MCP tool, etc. Read "session" as "trace" everywhere below; the two are the same thing.
>
> **Turn:** A turn is a single, complete unit of back-and-forth communication with a large language model: one input message and its corresponding response. In TraceRoost that is one LLM call (the Turns column, `turns` / `totalLlmCalls`, counts them), so a trace can contain many turns. The agents' own formats use "turn" for the whole prompt-to-response cycle (Codex's `turn_id`, `turn_context`, Cursor's `turn_ended`); where this document names those ids, or the trace-identity table's Turn column, it means that cycle, i.e. a trace.

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Extension Activation](#2-extension-activation)
3. [Data Ingestion Pipeline](#3-data-ingestion-pipeline)
4. [Local Log Ingestion](#4-local-log-ingestion)
5. [OTLP Collector](#5-otlp-collector)
6. [Session Summarizer](#6-session-summarizer)
7. [Per-Agent Summarizers](#7-per-agent-summarizers)
8. [SQLite Storage Layer](#8-sqlite-storage-layer)
9. [Session Data Model](#9-session-data-model)
10. [Frontend Architecture](#10-frontend-architecture)
11. [Cost Calculation](#11-cost-calculation)
12. [Auto-Configuration](#12-auto-configuration)
13. [Background Service Mode](#13-background-service-mode)
14. [Build Pipeline](#14-build-pipeline)
15. [TraceRoost Cloud: org link](#15-traceroost-cloud-org-link)

---

## 1. System Overview

```mermaid
graph TB
    subgraph Agents
        CP[GitHub Copilot<br/>OTLP HTTP spans]
        CC[Claude Code<br/>OTLP HTTP spans + logs]
        CX[Codex<br/>OTLP HTTP logs]
    end

    subgraph LocalLogs["Local log files / databases"]
        CL_LOGS["~/.claude/projects/**/*.jsonl"]
        CX_LOGS["~/.codex/sessions/**/*.jsonl"]
        CP_LOGS["~/.copilot/session-state/**/*.jsonl"]
        CP_VS["workspaceStorage/{hash}/chatSessions/{uuid}.jsonl<br/>(delta log: newer VS Code-family Copilot Chat)"]
        CP_JSON["workspaceStorage/{hash}/chatSessions/{uuid}.json<br/>(snapshot: older VS Code-family Copilot Chat)"]
        OC_DB["~/.local/share/opencode/opencode.db<br/>(SQLite: WAL merged at read time)"]
        CU_LOGS["~/.cursor/projects/**/agent-transcripts/**/*.jsonl"]
    end

    subgraph VSCode Extension
        COL[OtlpCollector<br/>HTTP :4318]
        LR[LogReader<br/>batch startup + 30s poll]
        STO[SessionStore<br/>5-min rolling span window]
        SUM[SpanSummarizer]
        WRI[DatabaseWriter]
        DB[(SQLite<br/>traceroost.db)]
        REPO[SessionRepository<br/>DB + live window]
        MCP[McpServer<br/>HTTP :4316/mcp]
        SID[SidebarPanel<br/>webview]
        DASH[DashboardPanel<br/>webview]
    end

    AGENT_MCP[Claude Code / MCP client] -- "POST :4316/mcp" --> MCP
    MCP -- listSessions / loadTimeline --> REPO

    subgraph Dashboard UI
        STATE[Preact Signals<br/>state.ts]
        TABS[Tab Components<br/>Sessions · Analytics · Advisor · Export · Import · Help<br/>+ gear-icon Settings panel: Alerts · Automation]
    end

    CP -- "POST /v1/traces" --> COL
    CC -- "POST /v1/traces<br/>POST /v1/logs" --> COL
    CX -- "POST /v1/logs" --> COL

    COL -- addSpan --> STO
    STO -- onUpdate → summarize → enqueue --> WRI

    CL_LOGS & CX_LOGS & CP_LOGS & CP_VS & CP_JSON & OC_DB & CU_LOGS --> LR
    LR -- "enqueue(card)" --> WRI

    WRI --> DB
    DB -- listSessions / queryDailyStats --> REPO
    STO -- live spans --> REPO
    REPO --> SID
    REPO --> DASH

    DASH -- "postMessage update<br/>+ analyticsData + burnRate" --> STATE
    STATE --> TABS
```

---

## 2. Extension Activation

The extension activates in a fixed sequence.

```mermaid
sequenceDiagram
    participant VS as VSCode
    participant EXT as extension.ts
    participant DB as SQLite (db.ts)
    participant STO as SessionStore
    participant REPO as SessionRepository
    participant COL as OtlpCollector
    participant CFG as autoConfig

    VS->>EXT: activate(context)
    EXT->>EXT: createOutputChannel('TraceRoost')
    EXT->>DB: openDatabase(globalStorageUri, extensionUri)
    Note over DB: Loads/creates traceroost.db<br/>Drops a trace store older than TRACE_STORE_VERSION (traceStore.ts)<br/>Applies schema + adds missing columns in place (schemaEvolution.ts)
    EXT->>STO: new SessionStore(context)
    EXT->>REPO: new SessionRepository(reader, writer, store)
    EXT->>REPO: migrateGlobalStateToSqlite()
    Note over REPO: One-time: globalState spans → SQLite
    EXT->>REPO: runRetention(retentionDays, blobsDir)
    Note over REPO: Delete sessions older than N days<br/>Evict orphaned blob files
    EXT->>STO: onUpdate → summarize → writer.enqueue<br/>→ drain → db.save + write last-write.json
    EXT->>COL: new OtlpCollector(port, store) + start()
    alt Port free
        COL-->>EXT: listening on :4318
    else EADDRINUSE
        COL-->>EXT: error: detect owner (plugin/standalone/foreign)
        EXT->>EXT: poll last-write.json every 3s<br/>reload DB snapshot on change
    end
    alt traceRoost.enableLogIngestion = true (default)
        EXT->>LR: new LogReader(log)
        Note over EXT: setImmediate → defer off activation stack
        EXT->>LR: collectFileMeta() → all session files sorted newest-first
        Note over EXT: Fast group (.jsonl etc.): batch=10, setTimeout 0ms
        loop Fast batch
            LR->>LR: parseFile(filePath, agentKey)
            LR->>WRI: enqueue(card, workspace)
            WRI->>DB: drain → save
        end
        Note over EXT: Slow group (.json snapshots): batch=2, setTimeout 50ms
        loop Slow batch (after fast group completes)
            LR->>LR: parseFile(filePath, copilot_vscode_json)
            LR->>WRI: enqueue(card, workspace)
            WRI->>DB: drain → save
        end
        EXT->>EXT: setInterval(logReader.scan, 30_000ms)
    end
    par Auto-configure agents: only with the user's recorded yes (agentSetup in ~/.traceroost/config.json) and only when no standalone TraceRoost owns the data dir or OTLP port (serviceOwnership.ts, §12)
        EXT->>CFG: autoConfigureCopilot(port, mode)
        EXT->>CFG: autoConfigureClaudeCode(port, mode)
        EXT->>CFG: autoConfigureCodex(port, mode)
    end
    EXT->>VS: registerWebviewViewProvider('traceRoost.dashboard')
    EXT->>VS: registerCommand('traceRoost.openDashboard')<br/>registerCommand('traceRoost.clearSessions')<br/>registerCommand('traceRoost.showStorageStats')<br/>registerCommand('traceRoost.exportData')<br/>registerCommand('traceRoost.exportDataRedacted')<br/>registerCommand('traceRoost.dumpSpanAttrs')<br/>registerCommand('traceRoost.exportTraces' · 'traceRoost.importTraces')<br/>registerCommand('traceRoost.setUpAgents' · 'traceRoost.removeAgentSetup')<br/>registerCommand('traceRoost.orgLink' · 'traceRoost.orgStatus' · 'traceRoost.orgLeave')<br/>registerUriHandler (deep links, §15)
    EXT->>VS: createStatusBarItem → 'traceRoost.openDashboard'
```

---

## 3. Data Ingestion Pipeline

There are two independent ingestion paths: OTLP (network) and local log files (disk). Both converge at `DatabaseWriter`.

```mermaid
flowchart TD
    subgraph OTLP["OTLP path (network)"]
        A[Agent emits OTLP payload<br/>HTTP POST /v1/traces or /v1/logs] --> B{Route}

        B -- /v1/traces --> T[processTraces<br/>Extract resourceSpans → spans]
        B -- /v1/logs  --> L[processLogs<br/>Extract logRecords → spans]
        B -- /v1/metrics --> M[processMetrics<br/>count only]

        T --> NS{Is Codex?}
        NS -- yes --> CS[Synthesise session ID<br/>Map OTEL trace → codex:conversation:turn]
        NS -- no  --> DS[Direct span<br/>preserve traceId + parentSpanId]

        L --> LS[Codex log reconstruction<br/>Prompt events → session boundary]

        CS --> ADD[store.addSpan]
        DS --> ADD
        LS --> ADD

        ADD --> UPD[updateSummary<br/>Increment heuristic counters]
        ADD --> TRIM[trimSpans<br/>Drop spans older than 5 min]
        ADD --> CB[Fire onUpdate callbacks]

        CB --> WRITE[Summarize → enqueue to DatabaseWriter]
        CB --> SID_CB[SidebarPanel<br/>300ms debounce + 5s heartbeat]
        CB --> DSH_CB[DashboardPanel<br/>300ms debounce + 10s heartbeat]
    end

    subgraph LOGS["Log file / database path (disk): see §4"]
        LF["~/.claude · ~/.codex · ~/.copilot · ~/.cursor · ~/.gemini/antigravity-cli<br/>JSONL files<br/>~/.local/share/opencode/opencode.db · agy conversations/*.db (SQLite)"] --> LR[LogReader<br/>parseFile / scanOpenCode / scan]
        LR -- "enqueue(card)" --> WRITE
    end

    WRITE --> SQLITE[(SQLite<br/>sessions + timeline_entries<br/>+ edit_details + blobs/)]
    WRITE --> SIG[last-write.json]

    DSH_CB --> DSH_U[dashboard.update<br/>repo.listSessions + queryDailyStats<br/>+ queryBurnRate → postMessage]
```

---

## 4. Local Log Ingestion

A parallel, network-free ingestion path that reads session files written to disk by each agent. Implemented in `src/logReader.ts` (`LogReader` class).

### File locations

| Agent | Format | Default path | Env override |
| --- | --- | --- | --- |
| Claude Code | JSONL (append log) | `~/.claude/projects/<project>/<uuid>.jsonl` | `CLAUDE_CONFIG_DIR` (comma-separated config dirs) |
| Codex | JSONL (append log) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (scanned recursively) | `CODEX_HOME` (comma-separated home dirs) |
| Copilot CLI | JSONL (event log) | `~/.copilot/session-state/<uuid>/events.jsonl` | None (written automatically) |
| Copilot Chat (VS Code-family, newer) | JSONL (delta log) | `workspaceStorage/<hash>/chatSessions/<uuid>.jsonl` | — |
| Copilot Chat (VS Code-family, older) | JSON (snapshot) | `workspaceStorage/<hash>/chatSessions/<uuid>.json` | — |
| OpenCode | SQLite database (WAL mode) | `~/.local/share/opencode/opencode.db` (Linux/Mac) | `OPENCODE_DATA_DIR` (comma-separated data dirs) |
| Antigravity CLI (`agy`, best effort) | JSONL step transcript + SQLite database (WAL mode, protobuf blobs) per conversation, `history.jsonl` | `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`, `~/.gemini/antigravity-cli/conversations/<id>.db` | `ANTIGRAVITY_CLI_DIR` (comma-separated roots; a name other tools already use; agy has none of its own on record) |
| Cursor CLI (`cursor-agent`) | JSONL (append log, one file per session) | `~/.cursor/projects/<sanitized-workspace>/agent-transcripts/<uuid>/<uuid>.jsonl` | `XDG_CONFIG_HOME`: checked live 2026-09-19 against a real install and does **not** relocate transcripts (only `cursor-agent`'s own config); probed defensively anyway in case a future version honors it |

`workspaceStorage` is at `~/Library/Application Support/<IDE>/User/workspaceStorage` (macOS), `%APPDATA%\<IDE>\User\workspaceStorage` (Windows), or `$XDG_CONFIG_HOME/<IDE>/User/workspaceStorage` (Linux), where `<IDE>` is any VS Code-family IDE. TraceRoost scans all known VS Code-family IDEs automatically (VS Code, VS Code Insiders, Cursor, Windsurf, VSCodium, Trae, and Kiro) via `VSCODE_FAMILY_IDE_NAMES` in `src/vscodeFamilyIdes.ts`. Standalone auto-config writes Copilot settings into every installed IDE's `settings.json`. Windows: Claude Code also checks `%APPDATA%\Claude\projects`, Codex `%LOCALAPPDATA%\Codex\sessions` and `%APPDATA%\Codex\sessions`, Copilot CLI `%APPDATA%\copilot\session-state`, OpenCode `%APPDATA%\opencode`. Linux/Mac: `XDG_CONFIG_HOME` is also checked for Claude, and OpenCode honors `XDG_DATA_HOME`.

### Copilot Chat: delta log format (`.jsonl`)

VS Code writes one JSONL per session where each line is an operation on the session state object, replayed in order:

| `kind` | Meaning |
| --- | --- |
| `0` | The whole session object (`creationDate`, `sessionId`, `inputState.selectedModel`, and any `requests` already made). First, and written again whenever VS Code compacts the log |
| `1` | Set: `k` is key path, `v` is new value (e.g. `["requests", N, "completionTokens"]`, or a whole request or the whole `requests` array) |
| `2` | Push: `k` is key path, `v` is array of items to append; with `i`, the array is first cut to `i` items (a re-sent prompt replaces the requests after it) |
| `3` | Delete the value at `k` (a deleted request leaves its slot, so later positions don't move) |

New turn: a request pushed to `k=["requests"]` (or present in a `kind=0` object). A `kind=1` update names its request by its position in the array as replayed so far. Response parts arrive in the request object and in later pushes to `k=["requests", N, "response"]`: a `toolInvocationSerialized` part is a tool call (written again as its state changes, so counted once per `toolCallId`), and a `textEditGroup` / `notebookEditGroup` part names a file the chat edited (`uri.fsPath`, `file:` URIs only).

Tokens per request: `completionTokens` is the request's output over all its model calls (set by `kind=1`, or in the pushed request; the later value wins). `promptTokens` is only the most recent call's prompt, so it is a lower bound on input. `modelTotals` (agent host sessions) sums input, cached and output tokens over every call, subagents included, and is used instead when present. `result.metadata.resolvedModel` names the model that served an `auto` request, and `result.metadata.toolCallRounds` its model calls. Chats in windows with no folder open are in `globalStorage/emptyWindowChatSessions/` (or `workspaceStorage/no-workspace/chatSessions/` in newer builds), read the same way.

### Copilot Chat: snapshot format (`.json`)

Older VS Code Copilot Chat versions (and newer ones with `chat.useLogSessionStorage` off) write the full session state as a single JSON object. The `requests` array contains all turns with `message.text`, `timestamp`, `modelId`, and tool call data, serialized as in the delta log, so a newer snapshot carries the same token fields; the oldest carry none. A request's own `modelId` wins over `inputState.selectedModel`, which names only what is selected now. Only collected when no `.jsonl` sibling exists for the same session UUID.

### OpenCode: SQLite database

OpenCode stores all session data in a local SQLite database (`opencode.db`) using WAL (Write-Ahead Log) mode. TraceRoost reads the database directly using `sql.js` (WASM SQLite), merging the WAL file at read time so in-progress sessions are visible immediately.

**WAL merge:** `opencode.db-wal` can be larger than the main database file when sessions are active. `_mergeWal()` parses the 32-byte WAL header (magic, page size, salt pair), iterates frames of size `24 + pageSize`, applies frames whose salt matches the database header, and returns a merged in-memory buffer for `sql.js` to open. The WAL mtime is checked alongside the database mtime so new sessions trigger a rescan.

**Two schemas** (`src/openCodeDb.ts`). OpenCode 1.x writes `session`, `message` (`data.role` user or assistant) and `part` (text, tool, step-finish, ...). OpenCode 2.0 and later (September 2026) write new sessions to `session_v2`, `session_message` (a `type` column: user, assistant, compaction, idle, ...) and, from 2.3, `session_part` (a message's tool calls; before 2.3 they are inline in its `data.content`). Upgrading keeps the v1 tables and copies each session into v2 with the same message ids, so a turn keeps its key. Each session is read from one schema: v2 when it is there (new, or copied), v1 only for a session not copied yet; a child session's parent is found whichever schema each is in. Choosing per turn instead counted a turn the two schemas split differently twice. The copy keeps only each message's last-step tokens, as v1 recorded them.

**Model calls:** each is one `llm` timeline entry, priced on its own model (`modelID` in v1, `model.id` in v2). A v1 assistant message's `tokens` is overwritten by each step it makes, so it holds only the last step; a message with several `step-finish` parts counts each part's tokens instead. A v2 assistant message is one step, and a v2 compaction is a call of its own. Input excludes the cache. Output excludes reasoning, so it is added, except in v1 records from before OpenCode's April 2026 fix, whose output already held it (their `tokens.total` shows it).

**Turns:** each user message opens a trace; a v1 assistant message belongs to the user message its `parentID` names (else the latest one before it). In v2 a prompt typed while its turn is still running (the last step stopped for tool calls, and no `idle` marker since) joins that turn. The trace's `userRequest` is its user message's text (the session title when it has none), and its key is derived from the session id plus the user message's id. A database that records only session totals puts them on the session's last turn. A child (subagent) session is not a trace: its model calls are folded into the root session's turn that was running when each was made (`subagentCount`).

**Timeline:** model calls and tool calls are merged and sorted by timestamp into `TimelineEntry[]`.

### Cursor CLI: transcript log

`cursor-agent`'s standalone terminal agent (a separate product from Cursor the IDE's built-in composer/chat agent; see §4's Copilot Chat vs. `vscodeFamilyIdes.ts` distinction for the analogous IDE-vs-CLI split). One JSONL file per session, one line per turn: `{"role":"user"|"assistant", "message":{"content":[...]}}` content blocks (`text`, `tool_use`), plus a `{"type":"turn_ended","status":...}` marker line.

Confirmed by direct inspection against a real install (`cursor-agent 2026.09.18-9a7762b`, 2026-09-19), not assumed:

- **No token/usage, model name, or workspace path exist anywhere in this format.** These are left as an honest gap (0 tokens, `model: 'cursor-agent'` placeholder that matches no pricing entry, `workspace: ''`) rather than guessed.
- **`turn_ended` does not persist per-turn.** Resuming a session (`cursor-agent --resume <id>`) removes the *previous* turn's `turn_ended` line and appends exactly one new one at the new end of file, confirmed with a real two-turn resumed session. A file with N real turns has only ever one `turn_ended` line on disk at read time. `_parseCursorFile` therefore counts real turns from `role: 'user'` lines (which do persist across a resume), not from `turn_ended` occurrences; `errors` reflects only the *most recently completed* turn's status, not a running total.
- **One clock: the prompt's `<timestamp>`.** Cursor adds `<timestamp>Friday, Sep 18, 2026, 7:06 PM (UTC-7)</timestamp>` (local wall-clock minute and its UTC offset) beside a prompt's `<user_query>`. A turn starts there (the first turn at the file's `birthtimeMs` when that is within two minutes after the stamp, being more precise: the file is written as the prompt is sent), a turn without one where the turn before it did, and ends where the next turn starts; the last ends at the file's `mtimeMs`.

### Antigravity CLI: transcript + conversation database (best effort)

Google's terminal agent `agy`. **No real capture has been checked**: the format below is third-party evidence, from an open-source session viewer's reverse engineering: its protobuf field numbers were read from the descriptors embedded in official agy 1.1.16 and 1.1.24 binaries and checked against real databases, its database DDL and schema fingerprint were recorded from a real agy 1.0.7 to 1.0.10 database, and its step types and tool argument names were observed in real transcripts. The fixture (`src/test/fixtures/agents/antigravity/synthetic/`) is synthetic. Only `~/.gemini/antigravity-cli/` is read, never the app/IDE trees (`~/.gemini/antigravity`, `antigravity-ide`) or `antigravity-backup`; encrypted `*.pb`, `implicit/` and `*.trajectory.json` are ignored.

- **Unit:** one conversation: its brain transcript, else its `.db` (`collectFileMeta` lists one entry; `parseFile` and `_scanAntigravity` read it). Change detection uses the newest mtime over the transcript, the `.db` and a WAL with frames (`-shm` ignored), stored against the unit file's size. `history.jsonl` / `cache/last_conversations.json` are shared, cached per root and re-read only when they change.
- **Turns:** one per transcript `USER_INPUT` step, plus any `.db` step of type 14 the transcript hasn't caught up with; earlier steps join the first turn. Key `derivedTraceKey('antigravity', <id>, 'step:<opener idx>')`. Prompt: the `history.jsonl` row matched by exact ms, then second, then text (a database-only opener takes the next unclaimed row), else the transcript `content` with agy's `<USER_REQUEST>`/`<ADDITIONAL_METADATA>`[/`<USER_SETTINGS_CHANGE>`] envelope stripped (`stripAntigravityEnvelope`). Workspace: `last_conversations.json`, else the conversation's history rows, else an unambiguous same-text unattributed row within ±60 s.
- **Tokens/model:** `gen_metadata.data` protobuf (`src/adapters/antigravity/proto.ts`, a small varint/length-delimited walker that only believes plausible values: token counts under a ceiling, model names that are short printable text): uncached input, output (thinking included), cache read; cache write is never recorded. Each non-zero generation goes to the turn holding its highest step index and becomes one `llm` entry. Model: `model_display_name`, else `response_model` with only `-exp-b` stripped, replaced by the covering `executor_metadata` effort-qualified name (`…-high`) when the bases agree. Pricing drops a Gemini effort suffix / `-exp-b` (`normalizeCostKey`).
- **No database** (or no usage yet): no token counts, model `agy` (matches no rate, so cost is unknown, never $0), `SOURCE_RANK_PARTIAL`, LLM calls counted from planner steps.
- **Tools:** each planner step's `tool_calls[]`: name and args, files from `view_file`/`write_to_file`/`replace_file_content`/`multi_replace_file_content`/`grep_search` argument keys. No result, error, call id or duration exists.
- **Adapter health:** transcript lines classified by `type` (`adapters/antigravity/known.ts`); the `.db` schema fingerprint (sha256 over `sqlite_master.sql` + `user_version`) is the version: `1.0.7–1.0.10` for the one known fingerprint, else `agy-schema:<12 hex>`.
- **Unconfirmed until a real capture exists:** that every conversation writes a brain transcript (and how far it lags the database mid-turn); the database's schema fingerprint for current agy releases (the only one on record is agy 1.0.7–1.0.10's); the step-type names, tool names and argument keys (`view_file` `AbsolutePath`, `write_to_file`/`replace_file_content` `TargetFile`, `grep_search`'s path key); that a model call's `step_indices` point at its planner step and its cache-read count excludes uncached input; the `gen_metadata` field numbers and the `-exp-b` / `-low|-medium|-high` model-name variants; whether subagents get their own conversation; and the Windows paths.

### Scan mechanics

```mermaid
flowchart TD
    ACT[Extension activate] --> EN{traceRoost.enableLogIngestion?}
    EN -- false --> SKIP[Skip log ingestion]
    EN -- true --> IMM[setImmediate: defer off activation stack]
    IMM --> COL[collectFileMeta<br/>Stat all session files → sort newest-first<br/>Build jsonlIds Set per chatSessions dir<br/>to skip .json files with .jsonl siblings]
    COL --> FAST[Fast group: .jsonl + others<br/>batch=10, setTimeout 0 ms between batches]
    COL --> SLOW[Slow group: .json snapshots avg 1.8 MB<br/>batch=2, setTimeout 50 ms between batches]
    FAST --> WRI[DatabaseWriter.enqueue]
    SLOW --> WRI
    WRI --> DB[(SQLite)]
    FAST -- all done --> SIGNAL[writeLastWriteSignal]
    SLOW -- all done --> SIGNAL
    SIGNAL --> TIMER[setInterval 30s → scan]
    TIMER --> INC[scan: re-stat all files<br/>parse only files whose mtime or size changed]
    INC -- cards --> WRI
```

**Incremental reads:** `_readNewLines` / `_readJsonFile` track `{ bytesRead, mtimeMs }` per file in a `Map<string, FileState>`. On each poll only files whose mtime or size has changed are re-parsed; the whole file is re-read each time (not byte-offset) to produce a complete card. `fileState` is persisted to a sidecar file under the extension's global storage (`LogReader.exportFileState`/`importFileState`, `logFileState.ts`'s `restoreLogFileState`/`writeLogFileState`) and restored before the first scan of a process, so an extension restart only re-parses files whose mtime/size actually changed since the last write, not every historical file from scratch. See `logReader.fileState.test.ts`. The file carries a version (`LOG_FILE_STATE_VERSION`): a parser fix that must correct already-stored sessions bumps it, and restoring an older file forgets the affected files so they're re-parsed and their rows rewritten once: version 2 re-reads Codex rollouts (within retention) stored with reasoning tokens counted twice (`logFileState.codexReparse.test.ts`); version 4 re-reads every file within retention once, one trace per turn (see Trace identity below; 3 was an interim development format); version 5 records each file's trace keys so a key a file stops producing is retired from the store.

**Two-phase startup loading:** the fast group (all non-.json files) runs first and surfaces recent sessions immediately. The slow group (legacy .json snapshots) starts after the fast group finishes, with a 50 ms gap between each 2-file batch to keep the extension host responsive (each ~60 ms parsing window).

### Data availability

| Field | OTLP | Claude / Codex logs | Copilot CLI log | Copilot Chat JSONL | Copilot Chat JSON | OpenCode SQLite | Cursor CLI log | Antigravity transcript + DB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Session ID, workspace | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | session ID only; no workspace field exists | ✓ (workspace from `history.jsonl`) |
| Model | ✓ | ✓ | ✓ | ✓ (per request; `resolvedModel` for `auto`) | ✓ (per request) | ✓ (per call) | ✗ not stored; `cursor-agent` placeholder | ✓ with the DB, else `agy` placeholder |
| Timestamps, duration | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | per prompt, to the minute (`<timestamp>`); file `birthtimeMs`/`mtimeMs` otherwise | ✓ per step |
| Input tokens | ✓ | ✓ | ✓ (per call from `session.usage_record`; before 1.0.107 from each `session.shutdown`'s increase) | last call's `promptTokens`; every call's with `modelTotals` | as JSONL in newer snapshots; ✗ in the oldest | ✓ | ✗ not stored anywhere on disk | ✓ with the DB (uncached + cache read) |
| Output tokens | ✓ | ✓ | ✓ | ✓ (`completionTokens` per turn) | as JSONL in newer snapshots; ✗ in the oldest | ✓ | ✗ not stored anywhere on disk | ✓ with the DB (thinking included) |
| Cache read / write tokens | ✓ | ✓ | ✓ (as input) | cache read with `modelTotals` only | as JSONL in newer snapshots | ✓ | ✗ not stored anywhere on disk | read ✓ with the DB; write ✗ |
| User request text | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (last user message) | ✓ | ✓ |
| Tool calls (names) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Tool call inputs / outputs | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ | ✓ (input only; no output/result recorded) | ✓ (input only) |
| File paths from tools | ✓ | ✓ | ✓ | changed files only (`textEditGroup`) | changed files only (`textEditGroup`) | ✓ | ✓ | ✓ |
| TTFT, per-tool timing | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Streaming speed, loop signals | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ (per-tool error data needed for `error_recurrence`/`chronic_tool_failures` doesn't exist) | ✗ (no per-tool error data) |
| Full turn timeline | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ (LLM + tool entries) | ✓ (LLM + tool entries) | ✓ (LLM + tool entries) |

Sessions produced by `LogReader` carry `dataSource: 'log'` on `SessionSummaryCard`; OTLP sessions carry `dataSource: 'otel'`. The UI shows an OTEL/Log source badge on each session row.

### Trace identity: one trace, one key

One prompt-to-response cycle of an agent (what the agents' own formats call a turn) is one trace, on every source, and it has one key everywhere: the local `sessionId`, the database row, the wire `session_id`, the delivery ledger, deep links and every per-session cache (`src/traceIdentity.ts`):

```
traceKey = toUuid(`${agent}:turn:${turnId}`)
```

`turnId` is the agent's own turn id, scoped by agent only (never by file or conversation), so a resumed or forked copy of a transcript upserts onto the original row. Prompt text, prompt length, file paths and timestamps never enter a key.

| Source | Turn | Key |
| --- | --- | --- |
| Claude Code transcript | opens at the first prompt line with a new `promptId`; interrupt markers, compaction carry-overs and slash-command lines sharing that promptId stay in it; a message typed mid-turn arrives inside a tool result and opens nothing (`src/claudeTurns.ts`) | `promptId`, exact. A transcript from before promptIds: derived (file id + the prompt line's `uuid`) |
| Claude Code OTEL | one `claude_code.interaction` | no turn id on the wire; joined to its transcript turn (`src/claudeTurnJoin.ts`): `session.id` names the file, the interaction start picks the prompt line within ±2 s (OTEL leads by 1–67 ms; a line more than 250 ms *before* is a neighbouring turn and never taken), `user_prompt_length` (equal or +1) breaks a tie. Not joinable after a short hold (5 s, `TRACEROOST_CLAUDE_JOIN_HOLD_MS`) → derived `claude:interaction:<session.id>:<start ms>`, never merged by guesswork |
| Codex rollout + OTEL | opens at a `user_message` (walked back over its bookkeeping lines); a `user_message` with the running turn's id opens nothing | `turn_id` (task_started / turn_context; OTEL `turn.id` / `turn_id`), exact. No turn id: derived (rollout id + prompt timestamp) |
| Copilot Chat (`.jsonl` / `.json`) | one request | `requestId`, exact for the log. Copilot OTEL keeps its own exact key (the invoke_agent span id): log ↔ OTEL id equality is unverified, so no cross-source merge |
| Copilot CLI, OpenCode, Cursor CLI, Antigravity CLI | one prompt (`user.message` / user message / `role: user` line / `USER_INPUT` step) | derived: conversation id + the opening record's own id, or its exact timestamp (Cursor: its position, since the format has no ids and only minute-precision prompt times; Antigravity: its step index) |

Derived keys carry `derived: true`. Subagent transcripts (`<session>/subagents/agent-*.jsonl`) never get a key: their usage, tool calls and files fold into the parent turn (the turn whose promptId they carry, else the last one started before them), which records `subagentCount`, matching OTEL, which counts subagent calls under the parent interaction. So the `agent` initiator no longer comes from Claude subagents. The conversation marker groups a conversation's turns by `conversationId` (the transcript / rollout / chat id).

**Source precedence.** A turn's log and OTEL cards are the same key, so "counting it once" is an upsert, not an overlap guess. Each card carries a `sourceRank`: OTEL with usage (3) > full transcript (2) > partial transcript or OTEL without usage (1). A lower rank never replaces a higher one; within a rank the newer card wins. The extension's `DatabaseWriter`, the standalone server's merge (`mergeCardsByKey` in `claudeConversation.ts`), the live/stored merge (`mergeSessions`) and the cloud forward path (`contentChangeForward.ts`, via `trace_revision.source_rank`) all apply it, so a transcript re-scan after the OTEL card landed never downgrades the row, locally or in the cloud.

**Changed turns only.** A growing transcript is re-parsed whole, but `parseFile`/`scan` return only the turns whose card changed since the last pass (`LogReader._onlyChanged`).

**Upgrading a store.** A trace store older than `TRACE_STORE_VERSION` (SQLite `PRAGMA user_version`, `src/database/traceStore.ts`: the extension's `traceroost.db` and the standalone server's `outcomes-cache.db`) is not migrated: its trace tables (sessions with their timelines, git-outcome caches, trace revisions, commit attribution, plan-limit hits) are dropped and refilled by reading the agent logs again from scratch (`LOG_FILE_STATE_VERSION` 4, and 5 with `TRACE_STORE_VERSION` 2), and queued or delivered trace records go with them, while settings, instruction suggestions, blame/turnover caches, plan-limit readings and rollups, the cloud link and the host id are kept. The trace-key manifest (the list of trace keys a host still holds, which lets the cloud retire rows deleted locally; `src/cloud/forward/traceManifest.ts`, see CLOUD_ARCHITECTURE.md) is built from `DatabaseReader.listTraceKeys(from, to)`, `countTraces` and `localHorizonMs()` in the extension, and from `traceKeysInWindow`/`countTracesInWindow`/`localHorizonOf` (`src/traceIdentity.ts`) over the standalone server's cards.

### Per-session language and change size

Every card gets `language` / `languageSecondary` and `filesChangedCount` / `linesAdded` / `linesRemoved` at the moment it is built (`_buildCard` in `logReader.ts` for log sessions, the end of `summarizeSpans()` for OTEL), so the database, the standalone server's in-memory store, export and cloud forwarding all read the same values without their own pass.

- **Language** (`src/language.ts`, byte-identical copy at `media/src/language.ts`, parity-tested in `src/test/language.test.ts`): a fixed allowlist (`typescript` `javascript` `python` `go` `rust` `java` `csharp` `cpp` `ruby` `php` `swift` `kotlin` `dart` `shell` `sql` `html` `css` `other` `none`), derived from the extensions of the session's distinct `filesRead` + `filesChanged` paths. Each distinct file counts once; non-code files (docs, JSON/YAML/TOML, lockfiles, config, dotfiles, images, text, CSV) and unknown extensions are excluded; a small explicit `OTHER_CODE_EXTENSIONS` set counts as `other`; Vue/Svelte components (`COMPONENT_EXTENSIONS`) count as `typescript` when the session touched any TypeScript file, else `javascript` (paths only, so `lang="ts"` is never read). Primary is the most common, secondary the runner-up (never `none`, may be `other`); ties break by count, then changed-over-read, then allowlist order.
- **Change size** (`src/editStats.ts`): `filesChangedCount` is the distinct `filesChanged` count (every file, code or not); lines come from the timeline's `editDetails`: old→new strings are line-diffed (common prefix/suffix trimmed, LCS on the middle), `apply_patch` hunks (parsed once in `summarizers/helpers.ts`'s `parseApplyPatchEditDetails`, for Copilot and Codex) count their `-`/`+` lines, a content-only write counts every line as added. Agent-authored edits, not git stats (`src/attribution/` is the git side). Undefined lines mean the source records no edit contents (OpenCode, Cursor, Codex/Copilot logs).
- Both are stored in `sessions` (`language`, `language_secondary`, `files_changed_count`, `lines_added`, `lines_removed`). Language and change-size cells read from Codex logs, which record no file paths, are `none` / unknown. Copilot Chat logs give the changed files (so a file count and a git outcome) but no line counts.

### Bypasses SessionStore / SpanSummarizer

`LogReader` produces `SessionSummaryCard` objects directly (via `_buildCard`) and writes them straight to `DatabaseWriter`. The OTLP path's `SessionStore` and `SpanSummarizer` are not involved.

---

## 5. OTLP Collector

A minimal HTTP/1.1 server (Node `http` module) that handles three OTLP routes plus a `GET /traceroost/plugin` probe (the parsing and Codex state live in `src/otlpIngest.ts`, shared with the standalone server) and maintains stateful session reconstruction for Codex.

```mermaid
graph LR
    subgraph HTTP Routes
        R1["GET /traceroost/plugin<br/>→ {traceroost:true, kind:'plugin'}"]
        R2["POST /v1/traces<br/>max body: 50 MB"]
        R3["POST /v1/logs<br/>max body: 50 MB"]
        R4["POST /v1/metrics"]
    end

    subgraph Codex Session State
        S1[codexFallbackTraceId<br/>resets after 30s inactivity]
        S2[codexSessionByOtelTraceId<br/>OTEL trace → session ID]
        S3[codexCurrentSessionByConversation<br/>conversation ID → active session]
        S4[codexSessionRootByTrace<br/>trace ID → root span]
    end

    subgraph Span Output
        SP[Span<br/>traceId · spanId · parentSpanId<br/>name · startTime · endTime<br/>attributes · status]
    end

    R2 --> PT[parseTraces<br/>resourceSpans→spans]
    R3 --> PL[parseLogs<br/>logRecords→spans]

    PT -- Codex spans --> S1
    PT -- Codex spans --> S2
    PT -- Codex spans --> S3
    PL -- codex.user_prompt --> S3
    PL -- non-prompt events --> S4

    PT --> SP
    PL --> SP
```

**Key non-obvious behaviour:** Codex session IDs (`codex:{conversationId}:{turnId}`) are assigned on arrival. Once set, the mapping is immutable even if spans arrive out of order or are retried. After summarization the card takes its canonical key, `traceKey('codex', turnId)`, the key its rollout turn gets (see §4, Trace identity).

---

## 6. Session Summarizer

`summarizeSpans()` is called on the live rolling span window (last 5 minutes). It groups raw spans into agent-session cards and computes cross-session efficiency metrics. Historical sessions are read directly from SQLite; the two sources are merged by `SessionRepository`.

```mermaid
flowchart TD
    IN["spans: Span[]"] --> GRP[Group spans by traceId<br/>Build parentSpanId → children map]

    GRP --> CP_FIND[Find invoke_agent spans<br/>Copilot roots]
    GRP --> CC_FIND[Find claude_code.interaction spans<br/>Claude roots]
    GRP --> CX_FIND[Group by codex session ID<br/>Codex roots]

    CP_FIND --> CP_SYN{Missing parents?}
    CP_SYN -- yes --> CP_SYNTH[Synthesise invoke_agent root<br/>for orphan spans]
    CP_SYN -- no --> CP_B
    CP_SYNTH --> CP_B[buildCopilotSessions]

    CC_FIND --> CC_SYN{Missing interaction?}
    CC_SYN -- yes --> CC_SYNTH[Synthesise claude_code.interaction]
    CC_SYN -- no --> CC_B
    CC_SYNTH --> CC_B[buildClaudeSessions]

    CX_FIND --> CX_B[buildCodexSessions]

    CP_B --> SESSIONS["SessionSummaryCard[]"]
    CC_B --> SESSIONS
    CX_B --> SESSIONS

    SESSIONS --> LOOP[detectLoopSignals<br/>per session]
    SESSIONS --> BG[Background spans<br/>orphans not in any session]
    SESSIONS --> EFF[EfficiencyReport<br/>token totals · TTFT · cache hit rate]

    LOOP --> OUT[FullSummary]
    BG --> OUT
    EFF --> OUT
```

---

## 7. Per-Agent Summarizers

Each agent uses a different span structure. The summarizers normalise these into a common `SessionSummaryCard`.

```mermaid
graph TB
    subgraph copilot["Copilot - buildCopilotSessions"]
        CP_ROOT[invoke_agent span<br/>root of session]
        CP_LLM[chat gpt-4.1 span<br/>type: llm<br/>tokens · model · TTFT<br/>output messages JSON]
        CP_TOOL[execute_tool span<br/>type: tool<br/>gen_ai.tool.name<br/>gen_ai.tool.call.arguments]
        CP_ROOT --> CP_LLM
        CP_ROOT --> CP_TOOL
    end

    subgraph claude["Claude - buildClaudeSessions"]
        CC_ROOT[claude_code.interaction<br/>root - may be synthetic]
        CC_LLM[claude_code.llm_request<br/>type: llm<br/>input/output/cache tokens<br/>ttft_ms · stop_reason]
        CC_TOOL[claude_code.tool<br/>type: tool<br/>tool_name · file_path]
        CC_ROOT --> CC_LLM
        CC_ROOT --> CC_TOOL
    end

    subgraph codex["Codex - buildCodexSessions"]
        CX_PROMPT[codex.user_prompt<br/>session boundary]
        CX_LLM[codex.sse_event / codex.completion<br/>type: llm · token counts]
        CX_TOOL[exec_command / apply_patch<br/>type: tool]
        CX_PROMPT --> CX_LLM
        CX_PROMPT --> CX_TOOL
    end

    CP_ROOT & CC_ROOT & CX_PROMPT --> CARD["SessionSummaryCard<br/>source · model · turns<br/>workspace · projectPath?<br/>tokens · cacheHitRate<br/>timeline: TimelineEntry[]<br/>filesRead/Changed/Searched<br/>toolCounts · errors · outcome"]
```

---

## 8. SQLite Storage Layer

Introduced in phases 1–4. The database is the authoritative source for all historical session data. The live 5-minute span window supplements it for in-progress sessions.

### Schema

```mermaid
erDiagram
    sessions {
        TEXT session_id PK
        TEXT trace_id
        TEXT source
        TEXT workspace
        TEXT project_path
        TEXT model
        INTEGER start_time
        INTEGER duration_ms
        INTEGER turns
        INTEGER input_tokens
        INTEGER output_tokens
        INTEGER cache_read_tokens
        INTEGER cache_create_tokens
        REAL cache_hit_rate
        INTEGER total_tool_calls
        INTEGER total_llm_calls
        INTEGER errors
        TEXT outcome
        INTEGER is_sidechain
        TEXT speed
        TEXT user_request
        TEXT tool_counts
        TEXT loop_signals
        TEXT files_read
        TEXT files_changed
        TEXT files_written
        TEXT files_searched
        TEXT files_changed_note
        REAL cost_usd
        TEXT data_source
        TEXT models
        TEXT one_shot_stats
        TEXT initiator
        TEXT conversation_id
        TEXT git_branch
        TEXT skills
        INTEGER derived
        INTEGER source_rank
        INTEGER subagent_count
        TEXT language
        TEXT language_secondary
        INTEGER files_changed_count
        INTEGER lines_added
        INTEGER lines_removed
        INTEGER created_at
    }
    timeline_entries {
        INTEGER id PK
        TEXT session_id FK
        TEXT span_id
        INTEGER position
        TEXT type
        TEXT label
        TEXT model
        INTEGER input_tokens
        INTEGER output_tokens
        INTEGER cache_read_tokens
        INTEGER cache_create_tokens
        INTEGER ttft
        INTEGER duration_ms
        TEXT action
        TEXT decision
        INTEGER is_error
        TEXT error_message
        TEXT timestamp
        TEXT speed
        INTEGER has_blob
    }
    edit_details {
        INTEGER id PK
        INTEGER timeline_entry_id FK
        TEXT file_path
        TEXT tool_name
        INTEGER has_blob
    }
    instruction_applied {
        TEXT id PK
        TEXT workspace
        TEXT category
        TEXT title
        TEXT suggested_text
        TEXT applied_to
        TEXT applied_text
        TEXT applied_at
        REAL baseline_cost_avg
        REAL baseline_turns_avg
        REAL baseline_error_rate
        REAL baseline_loop_rate
        INTEGER baseline_insufficient
    }
    instruction_dismissed {
        TEXT id PK
        TEXT workspace PK
        TEXT dismissed_at
    }
    sessions ||--o{ timeline_entries : "has"
    timeline_entries ||--o{ edit_details : "has"
```

Large string fields (`responseText`, `thinking`, `toolInput`, `fullResult`, `oldString`, `newString`) above 512 bytes are stored as files at `globalStorageUri/blobs/<spanId>-<field>.txt` rather than inline in the DB. The `has_blob` flag indicates when to read from disk instead.

The diagram shows the trace tables only. The same database also holds `trace_sends` (the delivery record behind `queryTraceSendStats`), `trace_revision` / `trace_revision_counter` (live reconciliation, §File Map), `git_outcome` / `git_outcome_key`, `file_blame`, `commit_attribution` and `cohort_turnover` (the §15 caches), `claude_join` (the Claude OTEL↔transcript join) and the `limit_*` tables (`src/planUsage/`): 18 tables in `SCHEMA_SQL`.

`one_shot_stats` (added for the one-shot/retry-rate metric) and `instruction_applied`/`instruction_dismissed` (added for the Advisor tab's instruction-suggestion tracking) are not tied to `sessions` by a foreign key in the diagram above: the former is a column on `sessions`, the latter two are keyed by `workspace` (a free-text column, not `sessions.workspace` as an FK) since suggestions are workspace-scoped, not session-scoped.

### Component responsibilities

```mermaid
graph TD
    subgraph srcdb["src/database/"]
        SCH[schema.ts<br/>SCHEMA_SQL - CREATE TABLE statements]
        DBT[db.ts<br/>TraceRoostDb - opens DB, applies<br/>schema + migrations, save/dispose]
        WRI[writer.ts<br/>DatabaseWriter - enqueue/drain/clearAll<br/>Computes cost_usd at write time]
        REA[reader.ts<br/>DatabaseReader - listSessions<br/>queryDailyStats · queryHourlyStats · queryLifetimeStats<br/>searchSessions · queryBurnRate · queryTraceSendStats<br/>loadSessionTimeline · loadBlob · listTraceKeys]
        MIG[migration.ts<br/>migrateGlobalStateToSqlite<br/>One-time globalState to SQLite]
        RET[retention.ts<br/>runRetention - DELETE old sessions<br/>Evict orphaned blob files]
    end

    subgraph srcroot["src/"]
        PRI[pricing.ts<br/>lookupRates · calcTokenCostUsd<br/>contextWindowTokens per model]
        REPO[sessionRepository.ts<br/>SessionRepository<br/>Merges DB + live window<br/>Single access point for session data]
    end

    DBT -- raw SqlDatabase --> WRI
    DBT -- raw SqlDatabase --> REA
    PRI --> WRI
    PRI --> REA
    WRI --> REPO
    REA --> REPO
    SCH --> DBT
    MIG --> REPO
    RET --> REPO
```

### Data flow: write path

```mermaid
sequenceDiagram
    participant STO as SessionStore
    participant SUM as summarizeSpans
    participant WRI as DatabaseWriter
    participant DB as SQLite
    participant BLB as blobs/ dir
    participant SIG as last-write.json

    STO->>SUM: getSpans() on each onUpdate
    SUM->>WRI: enqueue(SessionSummaryCard, workspace)
    WRI->>DB: BEGIN transaction
    WRI->>DB: INSERT OR REPLACE INTO sessions (incl. cost_usd)
    WRI->>DB: DELETE old timeline_entries for session
    WRI->>DB: INSERT timeline_entries + edit_details
    WRI->>DB: COMMIT
    WRI->>BLB: write blob files async (if content ≥ 512 bytes)
    WRI->>SIG: db.save() + write lastWriteMs
```

### Data flow: read path

```mermaid
sequenceDiagram
    participant DASH as DashboardPanel
    participant REPO as SessionRepository
    participant REA as DatabaseReader
    participant DB as SQLite
    participant STO as SessionStore
    participant WV as Webview

    DASH->>REPO: listSessions()
    REPO->>REA: listSessions(): historical from DB
    REPO->>STO: getSpans() → summarizeSpans(): live window
    REPO-->>DASH: merged + sorted SessionSummaryCard[]

    DASH->>REPO: queryDailyStats({ since: 30d })
    DASH->>REPO: queryLifetimeStats()
    DASH->>REPO: queryBurnRate(activeSessionId)
    REA->>DB: SELECT with aggregates / JOIN
    REA-->>DASH: DailyStatRow[] / LifetimeStats / BurnRate + Projection

    DASH->>WV: postMessage { type:'update', sessionSummary,<br/>analyticsData, burnRate }

    WV->>DASH: postMessage { type:'loadSessionDetail', sessionId }
    DASH->>REPO: loadSessionTimeline(sessionId)
    REA->>DB: SELECT timeline_entries + edit_details
    DASH->>WV: postMessage { type:'sessionDetail', timeline }

    Note over DASH,WV: No blob exchange: a stored timeline is shown without its blob-backed<br/>text (SessionRepository.loadBlob exists, but no message requests it)

    WV->>DASH: postMessage { type:'searchSessions', query }
    DASH->>REPO: searchSessions(query)
    REA->>DB: SELECT + COUNT with WHERE/ORDER/LIMIT
    DASH->>WV: postMessage { type:'searchResults', sessions, totalCount }
```

### Cross-window sync

When two VS Code windows are open and one holds the OTLP collector (port 4318), the other cannot collect spans. The non-collector window polls `last-write.json` every 3 seconds and reloads a fresh DB snapshot via `openReadonlySnapshot()` when the timestamp advances.

### Storage management

`traceRoost.sessionRetentionDays` (default 90) controls how long sessions are kept. `runRetention` is called at activation and every 24 hours. After deleting old rows it drops the `git_outcome` / `git_outcome_key` cache rows and `trace_revision` rows of sessions no longer stored, folds `trace_sends` rows older than an hour into one (the Team panel's counts are unchanged), VACUUMs when at least a quarter of the file is free pages (every save exports the whole file, free pages included), then scans `blobs/` and removes any file whose span ID is no longer in `timeline_entries`.

`traceRoost.showStorageStats` reports DB file size, blob directory size, session count, and date range to the Output channel.

---

## 9. Session Data Model

```mermaid
classDiagram
    class SessionSummaryCard {
        +sessionId: string
        +traceId: string
        +source: copilot, claude_code, codex, opencode, cursor
        +dataSource: otel, log
        +conversationId?: string
        +derived?: boolean
        +sourceRank?: number
        +subagentCount?: number
        +keyPending?: boolean
        +initiator?: user, agent, api
        +gitBranch?: string
        +claudeSessionId?: string
        +workspace: string
        +projectPath?: string
        +userRequest: string
        +model: string
        +models?: string[]
        +turns: number
        +inputTokens: number
        +outputTokens: number
        +cacheReadTokens: number
        +cacheCreateTokens: number
        +cacheHitRate: number
        +durationMs: number
        +startTime: string
        +filesRead: string[]
        +filesChanged: string[]
        +filesWritten: string[]
        +filesSearched: string[]
        +filesChangedNote?: string
        +toolCounts: Record~string,number~
        +totalToolCalls: number
        +totalLlmCalls: number
        +errors: number
        +outcome: text_response, tool_calls, unknown
        +timeline: TimelineEntry[]
        +backgroundSpans: BackgroundSpanSummary[]
        +loopSignals: LoopSignal[]
        +peakContextPerTurn?: number
        +oneShotStats?: OneShotStats
        +language?: SessionLanguage
        +languageSecondary?: SecondaryLanguage | null
        +filesChangedCount?: number
        +linesAdded?: number
        +linesRemoved?: number
    }

    class OneShotStats {
        +filesConsidered: number
        +oneShotFiles: number
        +retriedFiles: number
        +totalEdits: number
    }

    class TimelineEntry {
        +type: llm, tool, user_input, background
        +spanId: string
        +label: string
        +model?: string
        +inputTokens?: number
        +outputTokens?: number
        +cacheReadTokens?: number
        +cacheCreateTokens?: number
        +ttft?: number
        +durationMs: number
        +action?: string
        +responseText?: string
        +thinking?: string
        +toolInput?: string
        +resultSummary?: string
        +fullResult?: string
        +decision?: string
        +isError: boolean
        +errorMessage?: string
        +timestamp: string
        +editDetails?: EditDetail[]
    }

    class EditDetail {
        +filePath: string
        +oldString?: string
        +newString?: string
        +content?: string
        +toolName?: string
    }

    class DailyStatRow {
        +day: string
        +totalTokens: number
        +cacheReadTokens: number
        +cacheCreateTokens: number
        +outputTokens: number
        +costUsd: number
        +sessionCount: number
    }

    class BurnRate {
        +tokensPerMinute: number
        +costPerHour: number
    }

    class Projection {
        +totalTokens: number
        +totalCostUsd: number
        +remainingMinutes: number
        +contextFillPct: number
    }

    SessionSummaryCard "1" *-- "many" TimelineEntry
    TimelineEntry "1" *-- "many" EditDetail
    BurnRate "1" -- "0..1" Projection : paired with
```

**Lazy timeline loading:** `SessionSummaryCard.timeline` is always `[]` when read from SQLite. The webview requests individual timelines on demand via `loadSessionDetail`. Blob fields (`responseText`, `thinking`, `toolInput`, `fullResult`, edit `oldString`/`newString`) are written to `blobs/` but `loadSessionTimeline` does not read them back, and no webview message asks for them; `SessionRepository.loadBlob` has no caller today, so only a card still in the live span window shows that text.

---

## 10. Frontend Architecture

The dashboard is a Preact application bundled into `media/dashboard.js`. It uses `@preact/signals` for reactive state: no Redux, no Context, no prop drilling.

### Signal graph

```mermaid
graph TD
    subgraph coredata["Core data - set by DashboardPanel"]
        SIG_SUM[sessionSummary<br/>FullSummary or null]
        SIG_TOOLS[toolCalls<br/>Record of string to number]
        SIG_TL[sessionTimelines<br/>sessionId to TimelineEntry array]
        SIG_DS[dailyStats<br/>DailyStatRow array]
        SIG_LS[lifetimeStats<br/>LifetimeStats or null]
        SIG_BR[burnRateData<br/>BurnRateData or null]
        SIG_SR[searchResults<br/>SearchResultData or null]
        SIG_RSR[rangedSearchResults<br/>DB results for active time range]
    end

    subgraph uicontrols["UI controls"]
        SIG_LIM[sessionLimit<br/>number, default 25]
        SIG_AGT[selectedAgentFilter<br/>AgentFilter, default all]
        SIG_LANG[languageFilter · dataSourceFilter<br/>initiatorFilter · outcomeFilter<br/>each default all]
        SIG_WS[workspaceFilter<br/>WorkspaceFilter: repo name or hash, default empty]
        SIG_TAB[activeTab<br/>string, default sessions]
        SIG_TF[sessionTextFilter<br/>string]
        SIG_SK[sessionSortKey<br/>start_time · total_tokens · duration_ms · errors<br/>prompt · model · source · cost · workspace<br/>turns · outcome · signals · language · lines]
        SIG_SD[sessionSortDir<br/>asc or desc]
        SIG_TR[timeRange<br/>preset + optional since/until]
        SIG_INF[insightFilter<br/>all · loop · efficiency]
        SIG_IGN[ignoredInsightKeys<br/>Set of string]
    end

    subgraph Computed
        COMP_AF[agentFilteredSessions<br/>computed: filter by source + workspace]
        COMP_AWS[availableWorkspaces<br/>computed: unique workspace paths]
        COMP_DISP[displaySessions<br/>computed: last N sessions]
        COMP_RS[rangedSessions<br/>computed: time range + DB merge]
        COMP_FS[filteredSessions<br/>computed: text filter + sort]
        COMP_PRES[agentPresence<br/>computed: which agents active]
    end

    SIG_SUM --> COMP_AF
    SIG_AGT --> COMP_AF
    SIG_LANG --> COMP_AF
    SIG_WS --> COMP_AF
    SIG_SUM --> COMP_AWS
    COMP_AF --> COMP_DISP
    SIG_LIM --> COMP_DISP
    COMP_AF --> COMP_RS
    SIG_TR --> COMP_RS
    SIG_RSR --> COMP_RS
    COMP_RS --> COMP_FS
    SIG_TF --> COMP_FS
    SIG_SK --> COMP_FS
    SIG_SD --> COMP_FS
    COMP_RS --> COMP_PRES

    COMP_FS --> TAB_COMPS[Tab components]
    COMP_DISP --> TAB_COMPS
    SIG_TL --> TAB_COMPS
    SIG_DS --> TAB_COMPS
    SIG_LS --> TAB_COMPS
    SIG_BR --> TAB_COMPS
    SIG_SR --> TAB_COMPS
    SIG_TAB --> TAB_COMPS
```

**Key computed signal semantics:**

- `agentFilteredSessions`: all in-memory sessions filtered by agent pill, language, data source, and the Repo box (`workspaceFilter`, a name or hash matched through `repoInfo`). No limit applied. This is the root filter: all downstream computeds derive from it, so the workspace filter automatically scopes every tab.
- `availableWorkspaces`: sorted list of unique workspace paths from all loaded sessions. Drives the workspace dropdown options.
- `availableLanguages` / `availableAgents`: the Language dropdown's options and the Agent pills: only languages (primary or secondary) and agents (`source`) that at least one loaded session has, in allowlist / `AGENT_FILTER_ORDER` order, read from every loaded session rather than the filtered set; a selected value stays listed even with no data. `showAgentFilter` hides the pill row when only one agent has data and nothing is selected.
- `displaySessions`: `agentFilteredSessions` sliced to `sessionLimit` (most recent N). Used for the Traces table.
- `rangedSessions`: for bounded presets (7d/30d/…): merges `rangedSearchResults` (DB) with in-memory sessions that fall in the window. For "All": returns `agentFilteredSessions` directly.
- `filteredSessions`: `rangedSessions` with the text filter (or an Insights/Instructions evidence set, `evidenceSessionIds`), the initiator and outcome filters, and sort applied (`preOutcomeFilteredSessions` is the same cut before the outcome filter; it feeds the outcome filter's own counts). Used by the Traces table, Insights, and Efficiency charts within Analytics. Analytics charts that must stay time-ordered (Context growth) re-sort it by start time; Cost's per-day charts bin it by UTC day.

**Workspace field flow:** `workspace` is stored in the `sessions` SQLite table (always present, `NOT NULL`). `project_path` is an optional secondary path some OTEL exporters populate. Both are mapped by `DatabaseReader.listSessions` into `SessionSummaryCard`. For OTEL-sourced sessions, `workspace` is stamped onto the card by `DatabaseWriter.enqueue` (the summarizers produce `workspace: ''` as a placeholder). For log-sourced sessions, `_buildCard` receives and records the workspace at parse time.

### Tab component overview

Three tabs in the sticky tab bar: Traces (routing id `sessions`), Analytics, Advisor. Export and Import are actions, not views, so they're slide-in drawers (`tabs/Export.tsx`, `tabs/Import.tsx`): Export opens from the Traces filter row and exports what the filters select; Import opens from the Settings panel, from a file dropped anywhere on the dashboard (`useFileDrop` in `App.tsx`), or from the host's `switchTab` 'import' (`TraceRoost: Import Traces…`). The right of the header carries icon buttons: the Org button (full edition only; `media/src/orgPanel.ts`), an update button (standalone only, from `standalone/versionCheck.ts`), the bell, the action log (`src/actionLog.ts`'s record of every command TraceRoost ran), the gear, a `$` icon (`Pricing.tsx`, the rate tables behind it), a "Make a suggestion" link (`media/src/suggest.ts`: TraceRoost Cloud's public `/suggest` page with `?from=core&context=<version · tab>`, opened in the browser; in both editions), and Help. Alerts and Automation are not tabs: the bell opens its own slide-in Alerts panel (`media/src/AlertsPanel.tsx`) with three tabs: **Active** (what's firing now, with a way to the trace behind each and to its threshold), **Configure** (`Alerts.tsx`) and **Automation** (`Automation.tsx`). The gear opens the separate Settings panel (`ConfigPanel` in `App.tsx`: ingestion toggles, agent setup/removal, page size, theme and dashboard port in standalone, Import traces). Only the topmost of two open drawers handles keys (`media/src/dialogStack.ts`). The filter bar keeps Time and Agent visible; Prompt, Language, Repo, Outcome, Source and From sit behind a **Filters (n)** button (`filtersOpen`), each active one shown as a removable chip. Secondary views are sub-panels within the expanded session row, the Analytics layout, or the Advisor's Instructions sub-view.

```mermaid
graph LR
    APP[App.tsx<br/>sticky tab bar · time range picker<br/>agent filter pills · text filter] --> T1

    T1[Sessions<br/>sortable table: all columns<br/>OTEL/Log source badge per row<br/>expand-in-place detail panel]
    T1 --> D1[Overview sub-tab<br/>stat tiles · burn rate · InsightCards]
    T1 --> D2[Waterfall sub-tab<br/>waterfall: LLM calls + tool calls<br/>lazy timeline · blob expand]
    T1 --> D3[Flow sub-tab<br/>turn-to-tool semantic graph<br/>canvas · lazy timelines]
    T1 --> D4[Tools sub-tab<br/>donut chart + call table]
    T1 --> D5[Files sub-tab<br/>files changed · open in editor<br/>one-shot/retry-rate summary<br/>git outcome banner + per-file badges]

    T2[Analytics, one view at a time<br/>Cost · Output<br/>Efficiency · Agents]
    T2 --> A1[Cost per day: TimeBarChart stacked by agent<br/>headline vs previous period · cost table + CSV]
    T2 --> A2[AgentCard per agent with data: stat tiles<br/>incl. One-shot rate and Lines +/− tiles]
    T2 --> A3[Tokens per day: TimeBarChart<br/>input + output on one scale]
    T2 --> A4[ContextGrowthChart: animated<br/>per-session spotlight · play/pause/speed]
    T2 --> A5[CodeChangesChart: lines +/− per day or week<br/>files-changed line · agent-authored edits]

    T3[Advisor, one view at a time<br/>Recommendations · Instruction files<br/>Results]
    T4[Export<br/>full or redacted export<br/>format: JSON · CSV · Markdown]
    T5[Import<br/>preview + import a TraceRoost JSON export]
    T6[Help<br/>sticky TOC nav · glossary · OTEL setup]

    BELL[Bell icon<br/>AlertsPanel: slide-in] --> S0[Active<br/>what's firing now · View trace → · Adjust threshold →]
    BELL --> S1[Configure<br/>configurable threshold alerts, incl. daily cost<br/>VS Code notification with View Alert + Copy Prompt]
    BELL --> S2[Automation<br/>loop breaker · turn wrap-up<br/>error cascade · context compaction]
    GEAR[Gear icon<br/>ConfigPanel: slide-in<br/>ingestion toggles · agent setup · page size]
```

**Chart data isolation:** Analytics charts bin or re-sort `filteredSessions` by time themselves (cost and tokens per day, `costTrend.ts`; `ContextGrowthChart`), so the Traces table sort key has no effect on them.

### DashboardPanel ↔ Webview message protocol

```mermaid
sequenceDiagram
    participant EXT as DashboardPanel (Node)
    participant WV  as Webview (Preact)

    Note over EXT,WV: Initial load
    EXT->>WV: HTML with window.__INITIAL_SESSION_SUMMARY__<br/>window.__INITIAL_TOOL_CALLS__

    Note over EXT,WV: Live updates (onUpdate + 10s heartbeat)
    EXT->>WV: {type:'update', summary, …sessions delta (webviewSessionSync.ts),<br/>analyticsData:{dailyStats,lifetimeStats},<br/>burnRate:{sessionId,burnRate,projection},<br/>ingestion toggles, otlpPort, collectorConflict, currentWorkspace}
    EXT->>WV: {type:'planUsage' | 'logIngest' | 'actionLog' | 'runningGitCommands', …}
    WV->>EXT: {type:'requestFullUpdate'}

    Note over EXT,WV: Lazy timeline loading
    WV->>EXT: {type:'loadSessionDetail', sessionId}
    EXT->>WV: {type:'sessionDetail', sessionId, timeline}

    Note over EXT,WV: No blob message exists: see §9, lazy timeline loading

    Note over EXT,WV: Git outcome (on-demand, cached per panel lifetime)
    WV->>EXT: {type:'getGitOutcome', sessionId, workspace, filesChanged, startTime, endTime}
    EXT->>WV: {type:'gitOutcome', sessionId, outcome: GitOutcome | null,<br/>riskSignals, temperedLoopSignals, revision}
    WV->>EXT: {type:'getGitOutcomes', sessionIds}
    EXT->>WV: {type:'gitOutcomeCache' | 'gitOutcomeCacheBatch' | 'gitOutcomeDeferred', …}
    WV->>EXT: {type:'getRepoHash', workspace}
    EXT->>WV: {type:'repoHash', workspace, name, hash, githubUrl}

    Note over EXT,WV: Session search
    WV->>EXT: {type:'searchSessions', query:SearchQuery}
    EXT->>WV: {type:'searchResults', sessions, totalCount, offset}

    Note over EXT,WV: UI actions
    WV->>EXT: {type:'confirmClear'}
    WV->>EXT: {type:'openFile', filePath}
    WV->>EXT: {type:'exportSessionData' | 'exportSessionDataRedacted', sessionIds?, format: 'json'|'csv'|'markdown'}
    WV->>EXT: {type:'importSessionData', sessions}
    EXT->>WV: {type:'importProgress' | 'importDone' | 'importError', …}
    WV->>EXT: {type:'setVsCodeConfig', key, value} · {type:'reconfigureOtel'} · {type:'removeAgentSetup'}
    WV->>EXT: {type:'getInstructionFiles' | 'getAppliedSuggestions' | 'getDismissedSuggestions'<br/>| 'applyInstructionSuggestion' | 'dismissInstructionSuggestion' | 'removeInstructionSuggestion', workspace, id?}
    WV->>EXT: {type:'getOrgStatus'} and every 'org*' message → CloudBridge.handleOrgMessage (§15)
    WV->>EXT: {type:'openSidebar' | 'closeSidebar'}
    WV->>EXT: {type:'automation', automationId, agent, prompt, ...}
    WV->>EXT: {type:'alert', label, detail, severity}
    Note over EXT: showWarning/Error/InformationMessage<br/>with 'View Alert' (+ 'View Trace' for a single-trace alert) and 'Copy Prompt' buttons<br/>Copy Prompt writes the signal's agent instruction + evidence to the clipboard
```

---

## 11. Cost Calculation

Cost is computed in two places:

1. **Extension host** (`src/pricing.ts`): at write time; `cost_usd` is stored in the `sessions` row and used for all aggregate queries (`SUM(cost_usd)`, `queryDailyStats`, `queryBurnRate`).
2. **Browser** (`media/src/pricing.ts`): at display time; per-turn and per-trace cost shown in the expanded trace (waterfall rows, Flow tooltip, Overview tiles), the Analytics charts and the Advisor (`media/src/sessionMetrics.ts`'s `calcSessionCost` / `calcEntryCost`). The two rate tables are kept in sync manually. In the full edition a linked install overlays the org's own rates from TraceRoost Cloud on both tables (`src/cloud/org/pricingSync.ts`; every failure falls back to the local table), and the header's `$` icon (`Pricing.tsx`) shows which is in effect.

```mermaid
flowchart TD
    subgraph exthost["Extension host - write time"]
        CARD[SessionSummaryCard] --> PRI_EXT[src/pricing.ts<br/>calcTokenCostUsd]
        PRI_EXT --> DB_COST[sessions.cost_usd<br/>stored in SQLite]
    end

    subgraph browser["Browser - display time"]
        ENTRY[TimelineEntry<br/>model · tokens] --> LR[lookupRates<br/>normalise + prefix match]
        LR --> RATES{Rates found?}
        RATES -- no  --> ZERO[cost=0, modelUnknown=true]
        RATES -- yes --> TC[calcTokenCost<br/>input/cacheRead/cacheWrite/output<br/>per-MTok rate / 1,000,000]
        TC --> ENTRY_COST[calcEntryCost - waterfall row · Flow tooltip]
        TC --> SESS_COST[calcSessionCost - trace Overview · Analytics · Advisor]
    end

    subgraph analytics["Analytics - query time"]
        DB_COST --> AGG[queryDailyStats<br/>SUM cost_usd GROUP BY day]
        DB_COST --> LIFE[queryLifetimeStats<br/>SUM cost_usd]
        DB_COST --> BURN[queryBurnRate<br/>tokensPerMinute x costPerToken x 60]
    end
```

`contextWindowTokens` (stored in `src/pricing.ts`) enables the `Projection` calculation: given current session token usage and burn rate, estimate time to context exhaustion and final cost.

The models and rates themselves live only in `src/pricing.ts` (its `PRICING_LAST_UPDATED` comment dates the table) and are sourced and explained in `PRICING_SOURCES.md`; this document does not repeat the list, so a pricing refresh (`runbooks/README.md`) never has to touch it.

---

## 12. Auto-Configuration

When the extension activates it configures each agent, but only with the user's consent, and only
if it owns the job. TraceRoost asks once, in plain words, what it will change and what that turns on
(`src/agentSetupConsent.ts`, wording in `src/agentSetupText.ts`; **Set up agents** / **Not now** /
**Don't set up**; "Not now" records nothing and the question returns next start). The answer is shared
by every TraceRoost on the machine as `agentSetup` in `~/.traceroost/config.json`; `TraceRoost: Set Up
Agents…`, the Settings button and `traceroost agents setup` count as a yes. With a standalone
TraceRoost (background service, `traceroost`, the desktop app's collector) holding the data directory
or the OTLP port, the extension leaves agent settings alone and hands the job to the service
(`src/serviceOwnership.ts`: "the background service always wins"). The first yes writes the full set
(`SetupMode` `'full'`); every later start runs `'maintain'`, which only moves TraceRoost's own
`http://localhost:<port>` endpoint to the current port when it is still there and adds nothing the
user deleted. A file whose endpoint already names a different collector is left untouched entirely,
with a warning. `TraceRoost: Remove Agent Setup…`, the Settings button and `traceroost agents remove`
(`src/agentSetupRemoval.ts`) take out only what setup added, each key only while it still holds
TraceRoost's value, and record a no.

```mermaid
flowchart TD
    ACT[Extension activate] --> PAR[Run in parallel]

    PAR --> CP_CFG[autoConfigureCopilot<br/>VS Code global settings API<br/>standalone: autoConfigureCopilotStandalone writes every<br/>VS Code-family editor's settings.json: vscodeFamilyIdes.ts]
    PAR --> CC_CFG[autoConfigureClaudeCode<br/>~/.claude/settings.json]
    PAR --> CX_CFG[autoConfigureCodex<br/>~/.codex/config.toml]

    CP_CFG --> CP_KEYS["github.copilot.chat.otel.enabled = true<br/>exporterType = 'otlp-http'<br/>otlpEndpoint = http://localhost:{port}"]
    CP_KEYS --> CP_OUT{Changed?}
    CP_OUT -- yes --> RELOAD["'Reload VS Code to start tracing Copilot' prompt"]

    CC_CFG --> CC_KEYS["env block:<br/>CLAUDE_CODE_ENABLE_TELEMETRY=1<br/>OTEL_TRACES_EXPORTER=otlp<br/>OTEL_EXPORTER_OTLP_PROTOCOL=http/json<br/>OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:{port}<br/>OTEL_LOG_TOOL_DETAILS=1 · OTEL_LOG_TOOL_CONTENT=1<br/>OTEL_LOG_USER_PROMPTS=1"]

    CX_CFG --> CX_KEYS["[otel] table:<br/>log_user_prompt = true<br/>exporter = { otlp-http = { endpoint, protocol = 'json' } }<br/>trace_exporter = { otlp-http = { endpoint, protocol = 'json' } }"]

    CC_KEYS --> RESTART["'Restart Claude Code / Codex in your terminal' prompt"]
    CX_KEYS --> RESTART
```

The standalone server runs the same three at startup (`standalone/autoConfigLog.ts` prints every
warning), and a terminal asks the consent question itself: Enter is **Not now**, `y` is yes, `never`
is **Don't set up** (`standalone/agentsCli.ts`). Docker never touches agent settings; it could only
reach the container's own files.

---

## 13. Background Service Mode

Standalone-mode only (`traceroost service <cmd>`, dispatched from `standalone/cli.ts` before the
normal server bootstrap). Lets the server outlive a closed terminal, sleep, or reboot. Otherwise
incoming OTEL data has nowhere to go while nothing is listening, and agents don't queue or retry
failed exports, so the gap is permanent. Not applicable to the VS Code extension, which is already
kept running by the IDE itself.

`src/serviceConfig.ts` holds all the pure logic (config read/write, flag parsing, npx detection,
and the three service-definition generators) so it's unit-tested without shelling out to a real
OS service manager. `standalone/service/{macos,linux,windows}.ts` each pair that pure output with
the actual `fs`/`child_process` calls for their platform.

```mermaid
flowchart TD
    CLI["traceroost service install<br/>(standalone/cli.ts)"] --> NPX{Running via npx?}

    NPX -- yes --> BOOT["npm install -g traceroost@latest<br/>(visible, not silent)"]
    BOOT --> REEXEC[Re-invoke as the now-globally-linked<br/>`traceroost service install`]
    REEXEC --> DISPATCH

    NPX -- no --> DISPATCH{os.platform&#40;&#41;}

    DISPATCH -- darwin --> MAC["launchd LaunchAgent<br/>~/Library/LaunchAgents/com.traceroost.server.plist<br/>RunAtLoad + KeepAlive"]
    DISPATCH -- linux --> LIN["systemd --user unit<br/>~/.config/systemd/user/traceroost.service<br/>enable --now"]
    DISPATCH -- win32 --> WIN["Scheduled Task at logon<br/>+ generated run.cmd wrapper<br/>(env vars set per-task, not persisted globally)"]

    MAC & LIN & WIN --> CFG[Write ~/.traceroost/config.json<br/>ports · bindHost · dataDir]
    CFG --> LOG[All 3 platforms redirect stdout/stderr<br/>to dataDir/logs/service.log]

    STATUS["traceroost service status"] --> PROBE["HTTP GET http://bindHost:uiPort/health<br/>(wildcard bind → loopback, IPv6 bracketed;<br/>same convention as the Dockerfile HEALTHCHECK)"]

    UPDATE["traceroost service update"] --> NPMLATEST["npm install -g traceroost@latest"]
    NPMLATEST --> RESTART["platformService.restart&#40;&#41;<br/>(re-execs whatever now sits at the same install path)"]
```

A global install pins a version, and so does `npx` in practice: a bare `npx traceroost`
re-runs whatever npx cached without revalidating against the registry, so only `npx …@latest`
reliably resolves the newest release (the user-facing docs say `@latest` everywhere for this
reason). Either way a service definition points at a fixed on-disk path that only changes when
something overwrites it. `update` is that
"something": it shells out to `npm install -g traceroost@latest` (overwriting the files at
the path already baked into the service definition) and then restarts, so no service definition
rewrite is needed. `standalone/service/index.ts`'s `readGlobalVersion()` reads the installed
package's `package.json` before and after so the command can report what actually changed (or that
it was already current).

**Homebrew installs** (`brew install traceroost/tap/traceroost`, formula generated by
`scripts/homebrew-formula.mjs` and published to `traceroost/homebrew-tap` by the release workflow)
take a different upgrade path. `standalone/service/homebrew.ts` recognises a keg from the running
`cli.js` (`<prefix>/Cellar/traceroost/<version>/…`), so `install` and `update` run
`brew upgrade traceroost` instead of npm, and the service definition names Homebrew's
version-independent `opt` paths (`<prefix>/opt/traceroost/…` and `<prefix>/opt/node/bin/node`)
rather than the Cellar keg, which `brew upgrade` deletes. The formula has no `service do` block, so
`brew services` never runs a second copy.

`service install` opens the dashboard once it passes its health check (not under `--no-open` /
`TRACEROOST_NO_OPEN=1`, without a TTY, over SSH, or on Linux without a display;
`shouldAutoOpen` in `standalone/openBrowser.ts`); the service process itself never opens a browser.

`standalone/server.ts` reads `~/.traceroost/config.json` at startup, so an ad-hoc `npx`/`node
standalone/server.js` run and a service install share one config story instead of diverging.
`config.json` decides the ports: the `OTLP_PORT`/`UI_PORT`/`MCP_PORT` env vars win for a manual
run but not for the background service (`configuredPorts` in `src/serviceConfig.ts`: a service
definition written by an older version can't override a port changed later); `BIND_HOST` and
`DATA_DIR` env vars still win when set. The file also carries `sessionRetentionDays` (default 90,
`standalone/sessionRetention.ts`), the `agentSetup` answer (§12), the `install_id` and the auth
token. `service install` writes `config.json` just before registering the service (the freshly
started server reads it immediately) and, if registration fails, rolls the service back and
restores whatever `config.json` held before. Re-running `install` keeps existing settings: a flag
(`--otlp-port`, `--retention-days`, …) changes only its own setting, and the command prints what it
kept.

**One server per data dir.** Before it reads or writes anything in its data dir, the server takes
an exclusive lock, `<dataDir>/server.lock` (`standalone/dataDirLock.ts`): created with O_EXCL,
holding pid, hostname, start time and, once bound, its ports. Two servers on one dir would each
load `spans.json` and then overwrite each other's saves, so a second one is refused with a message
naming the running instance (pid, dashboard URL, how to stop it, or `DATA_DIR` + other ports for a
deliberate second instance). Run as the background service, a refused server waits and retries
every 10 s instead of exiting, so launchd's KeepAlive doesn't respawn it in a loop and it takes
over when the ad-hoc run stops. The lock is released on exit; a crashed holder's lock is taken
over on the next start: on the same host when its pid is gone (or is our own pid, as in a
restarted container), from another host (a shared filesystem, a re-created container) once the
30 s heartbeat that bumps its mtime is 90 s old. A holder whose lock was taken over exits without
saving. The VS Code extension takes no part: its spans live in its own SQLite store under VS
Code's global storage, and the per-machine files it does share with the server (forward queue,
delivery ledger, credential, always under `~/.traceroost`) are guarded per write by
`src/cloud/forward/fileLock.ts`.

`uninstall` removes the service definition only (on Windows that includes the generated
`<dataDir>/service/run.cmd` wrapper, and a task that's already gone isn't an error); it never
touches `~/.traceroost`'s data or config, matching the same separation the extension's Clear-All-Data command already keeps between
"stop this from running" and "delete my data."

---

## 14. Build Pipeline

Five independent esbuild targets produce five output bundles.

**Editions.** `node esbuild.js --edition=full|core` (default `full`) picks which of two products
the five bundles are. `core` resolves the three Cloud seams (`src/cloudBridge.ts` →
`src/cloudBridge.core.ts`, `media/src/orgPanel.ts` → `media/src/orgPanel.core.tsx`,
`standalone/cliCloud.ts` → `standalone/cliCloud.core.ts`) to inert stubs, defines
`process.env.TRACEROOST_EDITION` (both editions, all bundles) so literal edition checks fold away,
turns on syntax-level minification for the two standalone bundles (so those dead branches are
really dropped), and fails the build if any module under `src/cloud/`, `media/src/cloud/` or
`standalone/cloud/` would be loaded. `scripts/check-edition.mjs` re-checks the output; see
CONTRIBUTING.md → Editions and runbooks/RELEASING.md → Editions. A release ships one edition
everywhere: VSIX, npm, Docker and the desktop app, whose collector is built in the release's
edition (`TRACEROOST_DESKTOP_EDITION`, below). `TRACEROOST_EXTERNAL_SOURCEMAPS=1` makes a production
build also write external `.map` files (no `sourceMappingURL` comment, so the bundles are
unchanged); only the desktop app's full-edition staging uses it, for its notices.

```mermaid
graph LR
    subgraph Source
        SRC_EXT[src/extension.ts<br/>+ src/**/*.ts]
        SRC_DASH[media/src/dashboard.tsx<br/>+ media/src/**]
        SRC_SB[media/src/sidebarWebview.ts]
        SRC_SA[standalone/server.ts]
        SRC_CLI[standalone/cli.ts<br/>+ standalone/service/**]
    end

    subgraph esbuild targets
        B1[Extension bundle<br/>format: cjs · platform: node<br/>external: vscode, sql.js]
        B2[Dashboard bundle<br/>format: iife · platform: browser<br/>jsx: preact/jsx-runtime]
        B3[Sidebar bundle<br/>format: iife · platform: browser]
        B4[Standalone bundle<br/>format: cjs · platform: node]
        B5[CLI bundle<br/>format: cjs · platform: node]
    end

    subgraph Outputs
        O1[dist/extension.js<br/>dist/sql-wasm.wasm]
        O2[media/dashboard.js]
        O3[media/sidebar.js]
        O4[standalone/server.js]
        O5[standalone/cli.js]
    end

    SRC_EXT --> B1 --> O1
    SRC_DASH --> B2 --> O2
    SRC_SB --> B3 --> O3
    SRC_SA --> B4 --> O4
    SRC_CLI --> B5 --> O5
```

`sql.js` is loaded dynamically at runtime (not bundled) to keep the extension bundle small. The WASM binary is copied to `dist/sql-wasm.wasm` during the build and located via `extensionUri` at activation.

`standalone/cli.js` dispatches on its first argument. The subcommand modules (`service/**`,
`local/**`, and in the full edition `cloud/**` via `cliCloud.ts`) are bundled into `cli.js`
itself; the server is reached only through `import('./server.js')`, which `esbuild.js` leaves
external so the npm package ships one copy of the server (`standalone/server.js`) rather than a
second one inlined into the CLI.

**The desktop app** (`desktop/`, its own npm project, deliberately outside the pnpm workspace) is a
sixth, separate build: `desktop/esbuild.mjs` bundles `desktop/src/main.ts` to `desktop/out/main.js`
(`electron` external; checked as core in both editions, since the shell carries no Cloud code);
`desktop/scripts/stage-resources.mjs` builds the collector at the repo root in the desktop edition
(`TRACEROOST_DESKTOP_EDITION`, `desktop/scripts/edition.cjs`: `core` by default and the release's
edition in a release, via `release.yml` → `desktop-release.yml` → `desktop-{macos,linux,windows}.yml`;
`full` is built `--production` for a packaged app, so it is pinned to production TraceRoost Cloud),
checks it with `check-edition.mjs <edition>`, and copies what the app ships into
`desktop/resources/collector/` (the full edition adds `NOTICE.md` and `LICENSE-BSL-1.1` beside
`LICENSE`);
`desktop/scripts/third-party-notices.mjs` writes its notices; `desktop/electron-builder.cjs` packs a
DMG, a `.deb`/AppImage or an NSIS per-user installer (`pnpm run pack`, `pack:linux`, `pack:win`, plus
`checksums.mjs`). Signing is decided from the environment: macOS signs with a Developer ID
(`CSC_NAME` / `CSC_LINK`) and notarizes when an Apple credential set is present; Windows signs with a
certificate (`WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD`) or, when `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`
and `AZURE_CLIENT_SECRET` are set, Azure Artifact Signing with the account, profile and publisher
named in `electron-builder.cjs` (they are not secrets; every signature carries them). An unsigned
build is still attached to the release under its plain name. See `desktop/README.md`.

### Type-check vs bundle

```mermaid
graph LR
    TSC1["tsc --noEmit<br/>tsconfig.json: checks src/"] --> TC_ONLY[Type errors only<br/>No output]
    TSC2["tsc --noEmit -p media/tsconfig.json<br/>checks media/src/"] --> TC_ONLY
    TSC3["tsc --noEmit -p standalone/tsconfig.json<br/>checks standalone/"] --> TC_ONLY
    ESB[esbuild.js] --> BUNDLES[Bundles output<br/>No type checking]
    TC_ONLY & BUNDLES --> CI["pnpm run compile<br/>passes only when both succeed"]
```

`pnpm run check-types` runs a third pass, `tsc --noEmit -p standalone/tsconfig.json`, which
covers all of `standalone/**` (server, CLI, `local/`, `service/`, `db/`, `cloud/`) together with
the `src/**` it imports, so a type error anywhere in the standalone code fails `compile` and CI,
and a fourth, `tsc --noEmit -p tsconfig.test.desktop.json`, for `desktop/`.
Separately, `tsconfig.test.standalone.json` compiles the unit-tested standalone files and their
tests for `pnpm run test:unit` (`compile-tests:standalone`).

---

## 15. TraceRoost Cloud: org link

Everything in `src/cloud/` (`org/` for the link, `forward/` for the upload) is the **client half of
TraceRoost Cloud**, an optional layer that lets an org admin see cross-developer aggregates. The rest of the codebase reaches it only through
`src/cloudBridge.ts` (implemented by `src/cloud/bridge.ts`), `media/src/orgPanel.ts` and
`standalone/cliCloud.ts`, so the core edition (§14) can be built without any of it. The wire
contract, every endpoint a linked machine calls, the end-to-end send and the trace manifest are in
CLOUD_ARCHITECTURE.md; this section is the module map, the surfaces and the free/paid boundary. It is
built against two rules:

1. **Privacy is a property, not a promise.** An unlinked install makes *no* request to any
   TraceRoost service: no version ping, no "do you have an org" check. `getOrgStatus()` and
   `loadCredentials()` touch local disk only. The wire format has no free-text field, so
   there is nothing for source code to travel in.
2. **The free/paid line is single-player vs. multiplayer.** Everything about *my machine, my
   commits, my repositories* is free and ungimped. Cloud is *everyone's*: aggregation a local
   install genuinely cannot do. Nothing local is gated behind Cloud (whose own Free plan is
   described under "The free/paid boundary" below).

### Module map

| Module | Responsibility |
|---|---|
| `src/cloud/bridge.ts` | The full edition's `CloudBridge`, the only module outside `src/cloud/` reaches cloud code through it (`src/cloudBridge.ts` is the interface; `cloudBridge.core.ts` the inert stub) |
| `src/cloud/org/config.ts` | The one list of every URL the client can contact; `OrgCredentials` shape; `resolveOrgEnvironment()` (`TRACEROOST_ORG_URL` / `TRACEROOST_ORG_ENV`, else the picker's saved choice) |
| `src/cloud/org/environmentSelection.ts` | The *unlinked* Org panel's persisted environment pick; a linked machine uses the endpoint baked into its credential instead |
| `src/cloud/org/pkce.ts` | OAuth 2.0 PKCE (RFC 7636) + CSRF-state crypto; pure, no I/O |
| `src/cloud/org/callbackServer.ts` | One-shot `127.0.0.1:0` loopback listener for the redirect; cannot outlive the attempt |
| `src/cloud/org/credentials.ts` | `~/.traceroost/team.json`, mode 0600, keychain-ready via `CredentialStore` |
| `src/cloud/org/oauthClient.ts` | Token exchange / refresh / revoke, device flow, roster self-lookup |
| `src/cloud/org/tokenRefresh.ts` | The one way a linked machine rotates its tokens: refresh-then-save under the credential file's lock, re-read after acquiring, so two hosts sharing `team.json` never present an already-rotated token; counts unanswered presentations (`MAX_UNANSWERED_PRESENTATIONS`) and treats a network failure as no answer |
| `src/cloud/org/browser.ts` | Opens a URL in the default browser with no shell in between (one argv entry; Windows goes through the URL handler, not `cmd /c start`) |
| `src/cloud/org/link.ts` | `linkInteractive` (PKCE), `linkViaDevice` (RFC 8628), `leave` (local-first) |
| `src/cloud/org/status.ts` | `getOrgStatus()`: local-only status for the panel, dot and CLI, including the daily-ceiling notice |
| `src/cloud/org/linkWatcher.ts` | Notices a link or leave made outside this process (`traceroost org link`, another window or server sharing `~/.traceroost`) and starts/stops the scheduler and queues history accordingly |
| `src/cloud/org/reconcileUnsent.ts` | "Queue everything this install hasn't delivered yet": right after a link, the panel's **Check for unsent traces** button and `linkWatcher`; a bounded `RECONCILE_CONCURRENCY` (6) worker pool over `maybeEnqueueSession`, which checks the delivery ledger before building anything |
| `src/cloud/org/pricingSync.ts` | Fetches the linked org's own rate table and overlays it on `lookupRates()` (§11); every failure leaves the local table in effect |
| `src/cloud/org/clusterResolve.ts` | `traceroost cluster --repo <hash> --id <id>`: resolves a Repeat-work cluster's opaque session ids back to local sessions; only the machine that produced them can |
| `src/cloud/org/resolveRepoHash.ts` | Hash → local clone for the hand-off; not an oracle, no network |
| `src/cloud/org/privacy.ts` | `SENT` / `NEVER_SENT`: the payload promise, pinned by a test, mirrored on the consent screen |
| `src/cloud/org/panelController.ts` | Transport-agnostic handler for `org*` webview messages (link, status, leave, environment, payload preview, reconcile); `reconcileLocalSessions` delegates to `reconcileUnsent.ts` |
| `src/cloud/forward/schema.ts` | The wire format as hand-written types + enum maps; **never imports `SessionSummaryCard`** |
| `src/repoKey.ts` | HKDF/HMAC repository-key derivation from the local clone's root commit |
| `src/cloud/forward/buildSessionRollup.ts` | `SessionRollup` builder: explicit field-by-field, no spread, hashing done here |
| `src/cloud/forward/buildCommitRecords.ts` | Wire mapper for commit records (schema'd, but nothing builds and sends them yet; see CLOUD_ARCHITECTURE.md) |
| `src/cloud/forward/jsonSchemaValidate.ts` / `validate.ts` | Client-side validation against the committed schema (no `ajv` dependency) |
| `src/cloud/forward/buildInstructionTelemetry.ts` | `InstructionFileState` / `FileFootprint` / `SuggestionEvent` builders; prose fields structurally unreachable |
| `src/cloud/org/instructionTelemetry.ts` | Bridge: local Advisor state → instruction rollup → queue (linked only) |
| `src/cloud/org/suggestionLedgerStore.ts` | CLI's local applied/dismissed/reverted record (`~/.traceroost/instruction-ledger.json`) |
| `src/cloud/org/payloadPreview.ts` | Card → `RollupPayload` / `--explain-payload` text: the bridge that reads a `SessionSummaryCard`; `createPayloadBuildCache` memoizes repo-key/branch/outcome git work per reconcile run |
| `src/cloud/org/enqueueSession.ts` | Session close → forwarding queue; hard no-op unless linked; `maybeEnqueueSession` is ledger-gated |
| `src/cloud/org/contentChangeForward.ts` | Re-forwards a session whenever its built rollup *content* changed (`src/reconcile/payloadHash.ts`): the live-update path (`src/sessionForwarder.ts`, the standalone log scan), not the restart rediscovery, which keeps the cheap ledger short-circuit |
| `src/cloud/org/hostIdentity.ts` | This host's `host_id`: a random UUID kept in its own trace store (`cloud-host-id`), created on first linked use; the extension and the standalone server each have one |
| `src/cloud/forward/queue.ts` | `~/.traceroost/forward-queue.jsonl`: disk-backed, idempotent, capped (`DEFAULT_MAX_ITEMS` 5000, oldest-first eviction), 0600; eviction past the cap is logged, not silent |
| `src/cloud/forward/deliveryLedger.ts` | `~/.traceroost/delivered.json`: which queue items were confirmed delivered, so a restart's log rediscovery doesn't re-send a machine's history; `dropped.json` records rollups the cloud refused for good (400 schema-rejected, 413 too large) so the trace manifest leaves their keys out instead of waiting on them forever |
| `src/cloud/forward/fileLock.ts` | Cross-process advisory lock around the read-modify-write of the shared per-machine files (queue, ledgers, credential): the extension, the server and a CLI run can all hold them at once |
| `src/cloud/forward/forwardState.ts` | Small persisted record of how forwarding is going (last send, pause until, the persistent notice: re-link, update required, daily ceiling); read by `org status`, the dot and `getOrgStatus()`; kept apart from the queue so the two never contend |
| `src/cloud/forward/currentQueueStats.ts` | `getQueueStats()`: queue depth and stuck items (`STUCK_ATTEMPTS_THRESHOLD`) for the panel, the dot and `org status`; local files only |
| `src/cloud/forward/sender.ts` | `drainQueue()`: batching, backoff+jitter, the full failure table in its header: 401 (refresh once; `invalid_grant` clears credential and queue; too many unanswered presentations clears the credential but keeps the queue), 403 `install revoked` (clears credential and queue; any other 403 is transient), 426 `client_upgrade_required` (pause, keep queue), 409 `session_owned_elsewhere` (re-key and re-queue), 429 (`Retry-After`; with `X-TraceRoost-Ceiling: daily`, pause until `Retry-After` but never past midnight UTC, one notice per UTC day) |
| `src/cloud/forward/sessionRekey.ts` | Per-owner wire ids: a trace another member or org already holds is recorded in `~/.traceroost/rekeyed.json` and re-queued under an owner-salted id; every wire-id consumer (payload build, ledger, manifest, cluster resolution, `find`) follows the re-key |
| `src/cloud/forward/preview.ts` | `stableStringify`, shared by `--explain-payload` and the panel's **Show the exact payload**, so the two never disagree |
| `src/cloud/forward/wireAttribution.ts` | Attribution enum passthrough with a safe `unknown` default, shared by the commit and turnover builders |
| `src/cloud/forward/scheduler.ts` | Timer that runs `drainQueue`, **only when linked**, started/stopped on link/leave; keeps draining immediately while a backlog remains and nothing is stopping it, instead of one batch per 5-minute tick |
| `src/cloud/forward/traceManifest.ts` | The trace-key manifest: per-day chunks of the keys this host holds, tagged with its `host_id`, sent after a drain by the store's single writer (each host for its own rows); full sweep on startup/(re-)link, changed days otherwise |
| `schema/rollup.v1.json` | JSON Schema form of the wire format: committed, shipped, and served by the service |

**The split that makes instruction suggestions genuinely a Cloud feature:** the cloud finds the pattern (some file is read in
62% of sessions by four of six developers), the machine writes the text (which file, and the
sentence). The local hot-file rule (`src/suggestionRules.ts`) already fires at 20% of *one*
person's sessions (high priority at 40%); pooling
raises it to "four of you do, and none of your instruction files mention it," which no local
install can reach. The local Advisor is free and unchanged. `suggestedText` / `evidence` /
`title` never leave the machine; only `suggestion_id` (hashed), the enums, and the numeric
baseline. Apply loop: `traceroost advise --apply <id>` regenerates with real paths, appends,
captures a baseline; `vscode://agentlens.agentlens-dashboard/advise?id=…` is the editor deep
link, routed through VS Code's own URI scheme, not a custom-registered `agentlens://` one; see
`src/extension.ts`'s "Deep links" comment.

`traceroost --explain-payload [--last|--all|--session <id>|--since <date>]` and `--dry-run`
(`standalone/cloud/explainPayload.ts`) print the exact bytes for a real session, stable-key-ordered,
on a free install with no org. A test asserts the printed JSON equals the queued JSON.

The wire contract is owned **here**, in the client the sceptic already trusts, and the
service validates against the identical document. `src/cloud/forward/` is a closed island: every field
is a number, an enum, a hash or a timestamp, and a CI test walks `schema/rollup.v1.json` to fail
the build if any string is left unconstrained.
`install_id` lives in `~/.traceroost/config.json` (`src/serviceConfig.ts` `ensureInstallId`) and
is **not** in the payload; the service derives identity from the bearer token.

### Surfaces

- **Org panel** (`media/src/cloud/panels/OrgPanel.tsx`): a slide-in beside Settings, opened from a
  header icon carrying a state dot (grey not linked / green synced, blinking while a drain is in
  flight / amber queued or paused; the tooltip names the state). Its header reads "TraceRoost Cloud ·
  <org>" and its first row opens the Cloud team view, or the Cloud site when unlinked. The unlinked state is what almost every install shows forever; it states plainly
  that nothing is sent and offers `Show the exact payload` *before* linking.
- **CLI**: `traceroost org <link [--device|--browser]|status|verify|leave>` (`standalone/cloud/org-cli.ts`).
  `link` picks the device flow (RFC 8628: a URL and a code to approve from any device) wherever
  `service install` wouldn't open a browser (SSH, no display, non-TTY, `--no-open` /
  `TRACEROOST_NO_OPEN` (`chooseLinkFlow`, the same test as `shouldAutoOpen`); `--device` /
  `--browser` force either.
- **Command palette**: `TraceRoost: Link This Machine to an Org (Cloud)`, `TraceRoost: Org Link Status (Cloud)`,
  `TraceRoost: Unlink (Cloud)`.
- **Standalone server**: `GET/POST /api/org` (full edition only), dispatched through the same `panelController`.

### The free/paid boundary

**Free is my machine. Paid is everyone's**: structural, not administrative. A local install
cannot see other machines, so there is no flag to patch out and no fork that recovers Cloud features. The
full statement, and the things the free tier will never do (no feature removed to force an
upgrade, no quotas, no free self-hostable team server), lives with the pricing-page copy. (Cloud
itself has a Free plan: three developers, every Cloud feature; that is a Cloud plan, not a limit
on the free local tier.)

**The hand-off:** the service holds counts, not code, so "show me an example" is answered on the
machine that has the repo. `traceroost cohort --repo <hash|name> --merged <YYYY-MM> [--window]`
and `vscode://agentlens.agentlens-dashboard/cohort?repo=<hash>&merged=…&window=…`.
`src/cloud/org/resolveRepoHash.ts` re-derives
repo hashes for local clones only; it is not an oracle, and a deep link for an unknown repo
makes no request.

### The free outcome metric

`src/attribution/` and `src/turnover/` are **free forever, local, single-developer**. They have
no transport (the engines have no network path at all), and nothing they produce is gated. They
sit outside `src/cloud/` (they were moved out of it) so that nothing free depends on the cloud
directories, and they are MIT-licensed like the rest of the tool.

| Module | Responsibility |
|---|---|
| `src/attribution/commitScan.ts` | `git log --numstat` for a repo/window; detects an agent trailer, then discards the message |
| `src/attribution/sessionJoin.ts` | Candidate-session lookup (workspace in repo, span ends ≤ commit within a 72h lookback) |
| `src/attribution/fromSessions.ts` / `types.ts` | `toAttributionSessions()`: the narrow view of a card the join needs (no prompt or response text); `Confidence`, `ScannedCommit`, `CommitAttribution` |
| `src/attribution/blame.ts` | Per-commit line attribution via `git blame --line-porcelain`, fan-out capped |
| `src/attribution/index.ts` | `attributeRepository()` → `CommitAttribution[]` + honest coverage (unknown lines excluded from the denominator) |
| `src/database/attributionRepository.ts` | SQLite cache; a commit's attribution never changes once computed |
| `src/turnover/cohorts.ts` | Monthly cohorts; `measurableAt` / `isWindowElapsed`; a cohort is measured only once its window fully elapses |
| `src/turnover/survival.ts` | One `git blame HEAD` per file, bucketed by originating commit; proportional surviving-AI-lines estimate |
| `src/turnover/index.ts` | `computeTurnover()` → `TurnoverResult \| InsufficientData`; a bare percentage is never returned without a line/commit count and date range |
| `src/turnover/benchmarks.ts` | Published bands (30-day 12–18%, healthy <15%; 90-day 20–24%, healthy <22%); one place to change them |
| `src/turnover/cached.ts` | `computeTurnover` behind a "recompute only when HEAD, the date or the local sessions moved" rule wired to SQLite |
| `src/database/turnoverRepository.ts` | One row per repo; recompute skipped when `HEAD` is unmoved |

There is no dedicated Outcomes dashboard tab. Outcome signal (merged/committed/abandoned, per-file) is
shown inline in the Traces tab's Files sub-tab; see §10's tab overview, "git outcome banner + per-file
badges." The attribution/turnover engine is free, local and single-developer with no network path, and
is reached through `traceroost cohort` (§15's "the hand-off", `standalone/local/cohortCli.ts`), not
through a dashboard tab.

Confidence is the honest part: **certain** (trailer, or a session lists the file and the commit
lands in that session's own span), **probable** (session lists the file, commit within the
lookback window), **unknown** (no record; most commits on a real repo). Commit messages and
blame output stay in memory: neither is ever written to the database or a log.

### Leaving

`leave()` deletes the local credential and stops forwarding **before** it attempts the
server-side revoke. A developer who decides to leave while offline still leaves. This is a
design requirement, not a courtesy.

---

## File Map

```text
traceroost/
├── src/
│   ├── extension.ts              # Activation, commands, panels, status bar, retention
│   ├── otlpCollector.ts          # HTTP server, Codex session synthesis
│   ├── otlpParser.ts             # Pure parsing (tests/standalone)
│   ├── sessionStore.ts           # 5-min rolling span window, onUpdate callbacks
│   ├── spanStore.ts              # Standalone server's persisted span cap (pruneSpans, safe load/save)
│   ├── sessionRepository.ts      # Merges DB + live window; single session data access point
│   ├── spanSummarizer.ts         # Orchestrates per-agent builders
│   ├── pricing.ts                # Extension-host pricing: lookupRates, calcTokenCostUsd
│   ├── sidebarPanel.ts           # Sidebar webview
│   ├── dashboardPanel.ts         # Full dashboard webview, message protocol, alert notifications
│   ├── mcpServer.ts              # MCP server: exposes session history to Claude Code / MCP clients
│   ├── autoConfig.ts             # Copilot VS Code settings
│   ├── autoConfigNode.ts         # Claude/Codex file-based config + Copilot settings.json for every VS Code-family editor; removal counterparts
│   ├── agentSetupConsent.ts      # The agent-setup yes/no (`agentSetup` in ~/.traceroost/config.json), shared by every TraceRoost on the machine
│   ├── agentSetupRemoval.ts      # Remove agent setup: takes out only what setup added, per file
│   ├── agentSetupText.ts         # The setup question's wording, Node-free so the dashboard banner shows the same words
│   ├── serviceOwnership.ts       # Who may write agent settings when the extension and a standalone server both run (the service wins)
│   ├── ownerGate.ts              # Which parts of the extension a VS Code window runs, from what it knows of the shared database (pure)
│   ├── vscodeFamilyIdes.ts       # App-directory names for VS Code-family IDEs (Copilot Chat log discovery)
│   ├── exportData.ts             # JSON export helpers
│   ├── exportFormats.ts          # CSV + Markdown export serialization
│   ├── gitOutcome.ts             # On-demand git-outcome classification (merged, committed, abandoned or ambiguous; abandoned shows as Uncommitted)
│   ├── oneShotRate.ts            # One-shot / retry-rate metric: per-file edit-count aggregation
│   ├── logReader.ts              # LogReader: local log ingestion (Claude/Codex/Copilot CLI/Copilot Chat JSONL+JSON/OpenCode SQLite/Cursor CLI JSONL/Antigravity JSONL+SQLite)
│   ├── logFileState.ts           # Per-file parse state (LOG_FILE_STATE_VERSION) so activation doesn't re-parse every historical log
│   ├── historyReadiness.ts       # "Store is complete" gate the trace manifest waits on: true once a historical log pass completed
│   ├── traceHorizon.ts           # Evidence horizon of a host's trace store (earliest instant it still holds every trace)
│   ├── otlpIngest.ts             # OTLP span/log/metric parsing + Codex cross-payload state, shared by the collector and the standalone server
│   ├── sessionForwarder.ts       # Forward a changed session's rollup to Cloud: no-op unless linked (live OTLP update, periodic log scan)
│   ├── editStats.ts              # Agent-authored change size (files changed, lines +/−) from the agent's own edit/write calls: not git
│   ├── language.ts               # Per-session language allowlist + derivation: byte-identical copy of media/src/language.ts
│   ├── signalEvidence.ts         # Per-step evidence a LoopSignal carries (steps, trigger) so the waterfall can highlight them
│   ├── fsAtomic.ts               # Crash-safe file replacement (tmp + rename) for every on-disk store
│   ├── logLevel.ts               # TRACEROOST_LOG_LEVEL (info | debug), read on every call
│   ├── workspacePath.ts          # "Is this workspace the repo root or inside it": path-segment aware, so /repo-old never matches /repo
│   ├── loopDetector.ts           # Loop signal detection; shares getFileEditCounts with oneShotRate.ts
│   ├── instructionAdvisor.ts     # Advisor tab analysis: hot files, loop patterns, high turn counts
│   ├── instructionEffectiveness.ts # Before/after baseline metrics for applied instruction suggestions
│   ├── instructionFiles.ts       # Detects/reads/writes CLAUDE.md, copilot-instructions.md, AGENTS.md, .cursor/rules/traceroost.mdc
│   ├── serviceConfig.ts          # Background-service config file + launchd/systemd/Windows-task generators (pure, tested)
│   ├── httpSecurity.ts           # Shared hardening for the 3 standalone servers (UI/OTLP/MCP): Host-header validation (anti-DNS-rebinding) + bearer-token auth
│   ├── portResolver.ts           # Requested-vs-actually-bound port tracking so no consumer (auto-configure, dashboard URL, MCP endpoint) points at a dead port
│   ├── repoRemote.ts             # Local-only GitHub remote lookup for the Sessions repo-column tooltip: never sent to TraceRoost Cloud
│   ├── sessionRiskSignals.ts     # Post-hoc, on-demand risk detectors (session detail view): malfunction patterns visible only once a session is complete
│   ├── automationEngine.ts       # Server-side port of Automation's threshold evaluation for MCP tools: hand-kept in sync with media/src/tabs/Automation.tsx's own copy
│   ├── claudeUsageLines.ts       # Selects whole cumulative usage snapshots from growing Claude Code output lines
│   ├── claudeConversation.ts     # Merge a turn's OTEL + log cards by key, higher source rank wins (standalone server; the DB writer applies the same rule)
│   ├── claudeTurns.ts            # Claude transcript → turns (one per promptId), shared by the log reader and the OTEL join
│   ├── claudeTurnJoin.ts         # Claude OTEL interaction → transcript turn join (no turn id on the wire)
│   ├── otelTraceKeys.ts          # Gives OTEL-built cards their canonical key (Claude join, Codex turn id)
│   ├── traceIdentity.ts          # Canonical trace keys (toUuid), derived keys, source ranks
│   ├── actionLog.ts              # Persistent record of every shell command TraceRoost runs (header action-log button)
│   ├── repoKey.ts                # Repo hash from the clone's root commit (Traces table Repo (ID) column; HMAC primitives for cloud/)
│   ├── suggestionRules.ts        # Instruction-suggestion rules: byte-identical copy of media/src/suggestionRules.ts (test-enforced)
│   ├── webviewHtml.ts            # CSP nonce + shared webview HTML helpers
│   ├── webviewSessionSync.ts     # Revision-checked delta protocol for posting sessions to the dashboard webview
│   ├── edition.ts                # NOT_AVAILABLE_IN_CORE message
│   ├── planUsage/                # Claude Pro/Max + ChatGPT plan-limit readings (Codex rollouts, ~/.claude.json cache) → PlanUsageSnapshot
│   ├── types.ts                  # Shared extension-host types
│   ├── reconcile/
│   │   ├── reconciliationService.ts # Trace-outcome reconciliation (live reconciliation): in-flight dedup over GitOutcomeRepository, not a long-lived cache
│   │   ├── backgroundWatcher.ts  # Debounced fs.watch + fallback-poll orchestrator driving reconciliationService
│   │   ├── keyedDebouncer.ts     # Per-key debounce with a max wait, coalescing bursts of updates for one session
│   │   └── payloadHash.ts        # Content hash of a session's built rollup: detects any change worth re-forwarding
│   ├── database/
│   │   ├── schema.ts             # SCHEMA_SQL: CREATE TABLE statements + indexes
│   │   ├── db.ts                 # TraceRoostDb: open, migrate, save, dispose
│   │   ├── writer.ts             # DatabaseWriter: enqueue/drain, source precedence, blob writes, cost_usd
│   │   ├── reader.ts             # DatabaseReader: list, search, analytics, burn rate, blobs, trace keys in a window
│   │   ├── migration.ts          # migrateGlobalStateToSqlite (one-time)
│   │   ├── traceStore.ts         # TRACE_STORE_VERSION: drops and rebuilds a trace store older than it
│   │   ├── retention.ts          # runRetention: DELETE old sessions + blob eviction
│   │   ├── instructionRepository.ts # Applied/dismissed instruction-suggestion records
│   │   ├── gitOutcomeRepository.ts # SQLite cache for per-session git-outcome classification; invalidated by cache key, not TTL
│   │   ├── fileBlameRepository.ts # SQLite cache for per-file blame: re-blamed only when a file's blob sha changes
│   │   ├── traceRevisionRepository.ts # Canonical trace revisions (live reconciliation): advances only on a real outcome change
│   │   ├── outcomeKeyRepository.ts # What each session's git-outcome cache key was built from: lets reconcile skip `git log`
│   │   ├── attributionRepository.ts / turnoverRepository.ts # Caches for the attribution/turnover engines (§15)
│   │   ├── sessionsVersion.ts    # Write counter for the sessions table: cheap staleness check for SessionRepository's memo
│   │   ├── schemaEvolution.ts    # Adds missing columns in place for both SQLite stores (CREATE TABLE IF NOT EXISTS never does)
│   │   ├── claudeJoinRepository.ts # Persisted Claude OTEL↔transcript join decisions (`claude_join`)
│   │   └── types.ts              # Shared DB types
│   ├── attribution/              # Free, local commit attribution: git + session records, no network (§15)
│   ├── turnover/                 # Free, local cohort/survival engine built on attribution/ (§15)
│   ├── cloud/                    # TraceRoost Cloud client: org link (org/) + upload (forward/); BSL, see NOTICE.md; module map in §15
│   ├── cloudBridge.ts            # The one seam to cloud/ (interface + full impl via cloud/bridge.ts); §14 Editions
│   ├── cloudBridge.core.ts       # Core edition's inert CloudBridge: swapped in by `esbuild.js --edition=core`
│   ├── summarizers/
│   │   ├── claude.ts             # Claude Code session builder
│   │   ├── copilot.ts            # Copilot session builder
│   │   ├── codex.ts              # Codex session builder
│   │   ├── helpers.ts            # Shared attribute/token extraction
│   │   └── summarizerTypes.ts    # SessionSummaryCard, TimelineEntry, etc.
│   └── test/                     # Mocha unit tests (`pnpm run test:unit`), mirroring src/ (database/, cloud/, attribution/,
│                                 #   turnover/, reconcile/, media/ for webview logic); integration/ holds the `*.itest.ts`
│                                 #   suites run inside a real VS Code by tests/e2e/vscode/run.mjs
├── media/
│   ├── src/
│   │   ├── dashboard.tsx         # Entry point: mounts App into the webview DOM
│   │   ├── App.tsx               # Preact root, message handler, tab router, sticky tab bar, header icons
│   │   │                         #   (bell · action log · gear ConfigPanel · $ Pricing · suggest · Help; Org/update where applicable)
│   │   ├── state.ts              # Signals: sessions, timelines, analytics, filters, sort, time range, gitOutcomes, riskSignals, panels
│   │   ├── AlertsPanel.tsx       # Bell's slide-in Alerts panel: Active · Configure (Alerts.tsx) · Automation (Automation.tsx)
│   │   ├── dialogStack.ts        # The open drawers, topmost last: only the topmost traps Tab / closes on Escape
│   │   ├── a11y.ts               # prefersReducedMotion, useDialog
│   │   ├── agentColors.ts        # One VS Code chart colour per agent, everywhere (pills, dots, charts, Flow, sidebar)
│   │   ├── agentSetupText.ts     # Mirror of src/agentSetupText.ts for the dashboard's agent-setup banner
│   │   ├── language.ts           # Byte-identical copy of src/language.ts
│   │   ├── signalEvidence.tsx    # Step-level evidence for an insight (which timeline entries made it fire; efficiency checks recomputed here)
│   │   ├── dashboardPortCarry.ts # Settings → Dashboard port: the address to move to, preferences carried in the fragment (standalone/dashboardPort.ts's twin)
│   │   ├── types.ts              # Frontend types mirroring backend + analytics types
│   │   ├── pricing.ts            # Browser pricing: rate table, lookupRates, calcTokenCost
│   │   ├── sessionMetrics.ts     # calcSessionCost, calcEntryCost, fmtUsd, buildDailyCostMap, getDailyCostUsd
│   │   ├── utils.ts              # Formatting helpers, agent colors, session labels
│   │   ├── agentProfiles.ts      # Per-agent alert/automation thresholds incl. daily cost (localStorage)
│   │   ├── AgentThresholdInputs.tsx  # Reusable form input components for threshold editing
│   │   ├── signalFormulas.ts     # Hand-copied mirror of src/loopDetector.ts's SIGNAL_FORMULAS: webview can't import from src/, kept in sync by hand
│   │   ├── signalIcons.tsx       # Loop-signal glyphs shared by Sessions' Signals column and Insights' Recommendations tab
│   │   ├── hash.ts               # formatTraceIdHash: zero-dependency leaf module, avoids a state.ts/utils.ts import cycle
│   │   ├── costSavingActions.ts  # Aggregates loop-signal/hot-file/cache-rate signals into one ranked "how to save money" list
│   │   ├── BrandMark.tsx         # Inline brand mark SVG (currentColor): mirrors media/brand/mark-currentcolor.svg
│   │   ├── Wordmark.tsx          # "traceroost" wordmark as real text, not SVG, for crispness at small sizes
│   │   ├── sidebarWebview.ts     # Sidebar JS (no JSX)
│   │   ├── ViewNav.tsx           # Left-hand view menu for Analytics and Advisor (one view at a time, same ids as cloud's ?view=)
│   │   ├── planUsage.ts          # Plan-limit snapshot (mirrors src/planUsage/) + the "no data, no UI" render rules
│   │   ├── suggestionRules.ts    # Instruction-suggestion rules: byte-identical copy of src/suggestionRules.ts
│   │   ├── suggest.ts            # Header "Make a suggestion" link URL (public Cloud /suggest page; both editions)
│   │   ├── cloudInfo.ts          # TraceRoost Cloud pricing-page URL (core's only Cloud mention; both editions)
│   │   ├── orgPanel.ts           # The webview's one seam to the Org panel (cloud/panels/OrgPanel.tsx)
│   │   ├── orgPanel.core.tsx     # Core edition's inert Org panel stub
│   │   ├── cloud/panels/OrgPanel.tsx # TraceRoost Cloud Org panel (full edition; BSL)
│   │   ├── styles/
│   │   │   ├── base.css          # Global variables, layout primitives
│   │   │   ├── tabs.css          # Tab bar (sticky), tab-mini buttons
│   │   │   ├── toolbar.css       # Time range picker, agent filter pills, search bar
│   │   │   ├── components.css    # Cards, tables, tool-insights-table, empty states
│   │   │   ├── tooltip.css       # has-metric-tip, metric-tooltip (global hover tooltip)
│   │   │   ├── waterfall.css     # Trace waterfall timeline
│   │   │   ├── summaries.css     # Session detail expand: sw-detail, sw-bg-* blocks
│   │   │   ├── heatmap.css       # heatmap-axis-label used by Cost/Efficiency charts
│   │   │   ├── insights.css      # InsightCard styles
│   │   │   ├── graph.css         # Flow semantic graph canvas overlay
│   │   │   ├── help.css          # Help tab typography, TOC nav, glossary
│   │   │   └── export.css        # Export / Import drawers
│   │   └── tabs/
│   │       ├── Sessions.tsx      # Sortable session table, expand-in-place detail panel
│   │       │                     #   columns incl. Lang (abbreviation + "+1"), Changes, Out, Sig, Limit;
│   │       │                     #   changing the sort returns to page 1
│   │       │                     #   sub-tabs: Overview (InsightCards) · Waterfall · Flow · Tools ·
│   │       │                     #   Files (one-shot/retry-rate summary + git outcome banner/badges)
│   │       ├── Analytics.tsx     # Views: Cost (estimated cost and tokens per day, then plan limits when Settings › Show plan limits is on) · Output (outcome & token spend, code changes, by language) · Efficiency (efficiency map, hot files, context growth) · Agents (comparison incl. one-shot rate)
│   │       ├── PlanLimits.tsx    # Analytics' PLAN LIMITS section (5-hour / weekly plan windows)
│   │       ├── languageBreakdown.ts # BY LANGUAGE cut + agent-authored change-size totals (traces without line data never count as 0)
│   │       ├── GettingStarted.tsx # "Nothing recorded yet" empty state's next steps, shared by Traces and Analytics
│   │       ├── CloudNote.tsx     # Cloud note in Export/Import/Analytics: full: opens the Org panel; core: links to Cloud's pricing page
│   │       ├── outcomeTrend.ts   # Day/week binning (dayBins) for OUTCOME & TOKEN SPEND OVER TIME
│   │       ├── codeChanges.ts    # CODE CHANGES OVER TIME bins: agent-authored lines/files, traces without line data excluded
│   │       ├── Insights.tsx      # InsightCard component + generateInsights; clipboard copy icon
│   │       ├── Cost.tsx          # fmtUsd re-export
│   │       ├── TimeBarChart.tsx  # Stacked bars over time, one axis (Cost: cost and tokens per day)
│   │       ├── SessionCharts.tsx # ContextGrowthChart (animated), OutcomeTrendChart, CodeChangesChart, TurnsLink
│   │       ├── Traces.tsx        # Waterfall rows (Step/StepRow), background span groups
│   │       ├── Flow.tsx          # Turn-to-tool semantic graph (canvas), FlowCanvas component
│   │       ├── Agents.tsx        # computeStats helper used by Analytics AgentCard
│   │       ├── Tools.tsx         # ToolsChart (donut + table) used by Sessions detail
│   │       ├── Patterns.tsx      # Advisor tab views: Recommendations (how to spend less + instruction suggestions) · Instruction files · Results
│   │       ├── Efficiency.tsx    # Efficiency map and hot files (Analytics › Efficiency)
│   │       ├── Instructions.tsx  # Instruction-file suggestion cards (apply/dismiss) used by Patterns
│   │       ├── Import.tsx        # Import drawer: preview + import a TraceRoost JSON export
│   │       ├── Alerts.tsx        # Alert config UI (incl. daily cost threshold), checkAlerts, AlertNotification type
│   │       ├── Automation.tsx    # Automation config UI, checkAutomations, prompt building
│   │       ├── Settings.tsx      # Theme (standalone), page size, OTEL/log ingestion toggles + Clear All Data, MCP toggle, Configure OTEL (in gear-icon ConfigPanel)
│   │       ├── IngestionNote.tsx # Shared OTEL-vs-log-richness callout used by Help/Settings
│   │       ├── Export.tsx        # Full or redacted export UI: format: JSON · CSV · Markdown
│   │       ├── Pricing.tsx       # Rate tables behind the header's $ icon: reads from ../pricing and the Org panel's cloud rates
│   │       └── Help.tsx          # Sticky TOC nav, setup, signal/alert/automation reference, MCP setup, glossary (Privacy section full edition only; Cloud section in both: core's is a pricing-page link)
│   ├── dashboard.js              # Compiled Preact bundle
│   ├── dashboard.css             # Compiled styles
│   └── sidebar.js                # Compiled sidebar script
├── standalone/
│   ├── server.ts                 # Standalone HTTP server (no VS Code)
│   ├── cli.ts                    # npx entrypoint: `traceroost`: dispatches `service`, `agents`, `org`,
│   │                              #   `find`/`trace`/`patterns`, `advise`/`cluster`, `cohort`,
│   │                              #   `--explain-payload`; no args (or flags only) starts the server;
│   │                              #   any other word prints usage and exits 1
│   ├── cliArgs.ts                # Pure half of that dispatch: usage text per edition, what a flag-led argument list means
│   ├── agentsCli.ts              # `traceroost agents <setup|remove>`: the agent-setup answer from a terminal
│   ├── autoConfigLog.ts          # What the server prints after auto-configuring the three agents
│   ├── dataDirLock.ts            # One server per data dir: <dataDir>/server.lock (O_EXCL, heartbeat, takeover rules: §13)
│   ├── openBrowser.ts            # shouldAutoOpen (TTY, SSH, display, --no-open) + openInBrowser
│   ├── dashboardHtml.ts          # The dashboard page's HTML shell served at `/` (DashboardHtmlVars: no server state in the template)
│   ├── dashboardCsp.ts           # Content-Security-Policy for that page
│   ├── dashboardPort.ts          # Settings → Dashboard port: moving the UI port while the server runs
│   ├── sessionRetention.ts       # Retention for the server's in-memory log-sourced cards (sessionRetentionDays)
│   ├── sqlWasm.ts                # Where the server finds sql.js's wasm (its own dist/, never node_modules)
│   ├── instructionActions.ts     # The server's half of the Instructions tab (same messages dashboardPanel.ts handles)
│   ├── promptsFile.ts            # Where an automation prompt is appended when "Write prompts file" is on
│   ├── otelForwardGate.ts        # When an OTEL-built card is settled enough to forward to Cloud
│   ├── revisionForwardBatcher.ts # Batches reconciliation results into cloud forwards (extension.ts's pendingRevisions twin)
│   ├── ownerChannel.ts           # Private pipe the desktop app uses to ask its spawned collector to shut down cleanly
│   ├── requestBody.ts / requestGuards.ts / pathGuard.ts  # Bounded body reads (413), pure request guards, strict path containment
│   ├── local/                    # Free, local-only CLI analysis: no cloud imports (MIT)
│   │   ├── sessionLoader.ts      # Loads recorded sessions without starting the server
│   │   ├── traceCli.ts / patternsCli.ts / findCli.ts  # `trace`, `patterns`, `find`
│   │   ├── cohortCli.ts          # `cohort`: the turnover engine (src/turnover/) on the CLI
│   │   ├── adviseCli.ts          # `advise --list|--apply`
│   │   └── repoResolve.ts        # `--repo <name|hash>`; hash resolution is injected from cloud/
│   ├── cliCloud.ts               # CLI seam to cloud/ (core stub: cliCloud.core.ts)
│   ├── versionCheck.ts           # npm "update available" check for the standalone dashboard
│   ├── sseSessionSync.ts         # SSE side of the revision-checked session update protocol (src/webviewSessionSync.ts's twin)
│   ├── db/outcomesDb.ts          # Small SQLite DB for the standalone server's attribution/turnover/blame caches
│   ├── cloud/                    # Cloud (org link + upload) CLI surfaces (BSL, see NOTICE.md)
│   │   ├── cliBridge.ts          # Full edition's CliCloud
│   │   ├── org-cli.ts            # `org link|status|leave|verify`
│   │   ├── explainPayload.ts     # `--explain-payload`
│   │   ├── clusterCli.ts         # `cluster`
│   │   └── adviseTelemetry.ts    # advise --apply's ledger + SuggestionEvent step
│   └── service/
│       ├── index.ts              # `traceroost service <cmd>` dispatch, npx-bootstrap, logs/status, readGlobalVersion
│       ├── globalInstall.ts      # Is the running cli.js inside the global npm install? (canonical paths)
│       ├── homebrew.ts           # Recognise a Homebrew keg; `brew upgrade` path and opt-prefix service paths (§13)
│       ├── health.ts             # HTTP probe used by `service status` on all 3 platforms
│       ├── macos.ts              # launchd install/uninstall/start/stop/restart
│       ├── linux.ts              # systemd --user install/uninstall/start/stop/restart
│       └── windows.ts            # Scheduled Task install/uninstall/start/stop/restart
├── desktop/                      # Electron menu-bar/tray app (own npm project; ships the collector in the release's edition: §14)
│   ├── src/main.ts               # Main process: window, tray (tray*.ts), collector supervision (collector.ts, handshake.ts, backoff.ts), autostart, prefs
│   ├── esbuild.mjs               # Bundles src/main.ts → out/main.js (electron external)
│   ├── electron-builder.cjs      # DMG / deb / AppImage / NSIS packaging; macOS + Windows signing decided from the environment
│   └── scripts/                  # stage-resources.mjs (builds core at the repo root), checksums, smoke-packaged, winget manifests, …
├── schema/rollup.v1.json         # The Cloud wire format as JSON Schema (§15)
├── scripts/                      # check-edition.mjs, prepare-edition.mjs, homebrew-formula.mjs, configure-*.sh/.ps1, third-party-notices.mjs, …
├── esbuild.js                    # Build configuration (5 targets; `--edition=full|core`)
├── package.json                  # VS Code manifest + scripts
└── ARCHITECTURE.md               # This file
```
