# OpenTelemetry upstream watch: 2026-12-07

## Claude Code

Read by: `src/spanSummarizer.ts`, `src/claudeTurnJoin.ts`, `src/otlpIngest.ts`, `src/otelTraceKeys.ts`

### Monitoring docs (metrics, events, span attributes)

<https://code.claude.com/docs/en/monitoring-usage.md>

- Changed: 53 line(s)

```diff
-     "OTEL_EXPORTER_OTLP_ENDPOINT": "http://collector.example.com:4317",
- | `OTEL_LOG_RAW_API_BODIES` | Emit the full Anthropic Messages API request and response JSON as `api_request_body` / `api_response_body` log events (default: disabled). Bodies can include the entire conversation history. Enabling this implies consent to everything `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`, and `OTEL_LOG_TOOL_CONTENT` would reveal | `1` for inline bodies truncated at the content limit (60 KB by default), or `file:<dir>` for untruncated bodies on disk with a `body_ref` pointer in the event |
- Distributed tracing exports spans that link each user prompt to the API requests and tool executions it triggers, so you can view a full request as a single trace in your tracing backend.
- Each user prompt starts a `claude_code.interaction` root span. API calls, tool calls, and hook executions are recorded as its children. Tool spans have two child spans of their own: one for the time spent waiting on a permission decision and one for the execution itself. When the Agent tool, or legacy Task tool, spawns a subagent, the subagent's API and tool spans nest under the parent's `claude_code.tool` span.
- | `tool_use_id` | The model's `tool_use` block id for this call. Matches the `tool_use_id` on the [tool\_result](#tool-result-event) and [tool\_decision](#tool-decision-event) events and in hook payloads, so you can join the span to those records | |
- | `new_context` | `claude_code.tool` | The tool call's result, whatever the tool | `OTEL_LOG_TOOL_CONTENT` |
- The value can be the path to an executable file, including a path that contains spaces, or a shell command line with arguments. On Windows, the value always runs through the shell, so quote a path that contains spaces inside the JSON value.
- * `prompt.id`: UUID correlating a user prompt with all subsequent events until the next prompt. See [Event correlation attributes](#event-correlation-attributes).
- When a user submits a prompt, Claude Code may make multiple API calls and run several tools. The `prompt.id` attribute lets you tie all of those events back to the single prompt that triggered them.
- | `prompt.id` | UUID v4 identifier linking all events produced while processing a single user prompt |
- | `message.uuid` | UUID of the message as persisted in the session transcript, the `~/.claude/projects/*/*.jsonl` files. Present on `assistant_response`, on `api_response_body`, and on `user_prompt` except for command dispatches, which can produce zero or many messages. On `api_response_body`, and on an `assistant_response` event [without a `tool_use_id`](#assistant-response-event), this is the response's final transcript entry, which the next turn's `parentUuid` chains from. Requires Claude Code v2.1.274 or later on `api_response_body` |
- To trace all activity triggered by a single prompt, filter your events by a specific `prompt.id` value. This returns the user\_prompt event, any api\_request events, and any tool\_result events that occurred while processing that prompt.
- * `message.uuid`: UUID of the resulting user message, matching the persisted transcript entry. Absent on command dispatches, which can produce zero or many messages.
- * `tool_input` (when `OTEL_LOG_TOOL_DETAILS=1`): JSON-serialized tool arguments. Individual values over 512 characters are truncated, and the full payload is bounded to \~4 K characters. Applies to all tools including MCP tools.
- * `enabled_via`: how the plugin came to be enabled: `"default-enable"`, `"org-policy"`, `"admin-install"`, `"seed-mount"`, or `"user-install"`. The `"admin-install"` value means the plugin is set to required or auto-install for your organization in [**Organization settings > Plugins & skills**](https://claude.ai/admin-settings/skills?tab=inventory). Before v2.1.246, Claude Code reported these plugins as `"user-install"` or `"seed-mount"`
- * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. In safe mode this event reports configured inventory only; the plugin's commands, skills, hooks, and MCP servers don't load. Requires Claude Code v2.1.169 or later
- To capture MCP server activity with full call detail, enable the logs exporter and set `OTEL_LOG_TOOL_DETAILS=1`. Each MCP operation then produces structured events that carry the server name, tool name, and call arguments alongside the standard identity attributes:
- | `tool_result` | Each MCP tool call with `tool_name` and `mcp_server_scope`, a `tool_parameters` payload containing `mcp_server_name` and `mcp_tool_name`, and a `tool_input` payload containing the call arguments |
- When building detection rules, look up the signal you want to monitor and query your backend for the corresponding event and attributes:
+ > [!NOTE]
+ >
+ >
+ > If you set **OTLP endpoint** under **Telemetry & updates** in the [Enterprise Admin Console](https://claude.com/docs/third-party/claude-desktop/admin-console-claude-code), terminal sessions that export there don't follow your endpoint, protocol, or gRPC certificate variables. To send their data somewhere else, change that field in the console. If you set `OTEL_EXPORTER_OTLP_ENDPOINT`, even in managed settings, those sessions still export to the console's collector.
+ > Run `/status` to check a session on Claude Code v2.1.331 or later. Only terminal sessions that get their collector from the console show a **Telemetry** row, which lists that collector's host. If the row starts with `not sent to`, the session isn't exporting. See [which computers follow the console](https://claude.com/docs/third-party/claude-desktop/admin-console-claude-code#which-settings-take-priority), [what else it replaces](https://claude.com/docs/third-party/claude-desktop/admin-console-claude-code-reference#managed-settings-beside-the-console), and [which certificate variables to set](#mtls-authentication).
+     "OTEL_EXPORTER_OTLP_ENDPOINT": "https://collector.example.com:4317",
+ Skip this section for sessions that export to the [Enterprise Admin Console's collector](#administrator-configuration).
+ | `OTEL_LOG_RAW_API_BODIES` | Emit the full Anthropic Messages API request and response JSON as `api_request_body` / `api_response_body` log events (default: disabled). Bodies can include the entire conversation history. Enabling this implies consent to everything `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`, and `OTEL_LOG_TOOL_CONTENT` would reveal. In [Code Mode](https://code.claude.com/docs/en/code-mode.md#trace-calls-from-code), your backend can receive output through the last two that the bodies lack | `1` for inline bodies truncated at the content limit (60 KB by default), or `file:<dir>` for untruncated bodies on disk with a `body_ref` pointer in the event |
+ For a session that exports to the [Enterprise Admin Console's collector](#administrator-configuration), use the variables in the `http/protobuf`, `http/json` row, whichever protocol you chose in the console. Claude Code ignores the variables in the `grpc` row for that collector, including `OTEL_EXPORTER_OTLP_CERTIFICATE`. If the collector uses a private CA, [set `NODE_EXTRA_CA_CERTS`](https://code.claude.com/docs/en/network-config#custom-ca-certificates) to trust it.
+ Distributed tracing exports spans that link a user prompt to the API requests and tool executions it triggers. You can view a full request as a single trace in your tracing backend.
+ A user prompt that starts a turn opens a `claude_code.interaction` root span. API calls, tool calls, and hook executions are recorded as that span's children.
+ Tool spans have two child spans of their own: one for the time spent waiting on a permission decision and one for the execution itself. When the Agent tool, or legacy Task tool, spawns a subagent, the subagent's API and tool spans nest under the parent's `claude_code.tool` span.
+ In Code Mode, [calls from code](https://code.claude.com/docs/en/code-mode.md#trace-calls-from-code) nest under the `REPL` tool's `claude_code.tool.execution` span.
+ | `tool_use_id` | The model's `tool_use` block id for this call, or an ID that Claude Code generates for a [call from code](https://code.claude.com/docs/en/code-mode.md#monitor-code-mode-with-opentelemetry) in Code Mode. Matches the `tool_use_id` on the [tool\_result](#tool-result-event) and [tool\_decision](#tool-decision-event) events and in hook payloads, so you can join the span to those records | |
+ | `new_context` | `claude_code.tool` | The tool call's result. Absent for `REPL` and `Poll`, the tools that run [Code Mode](https://code.claude.com/docs/en/code-mode.md#trace-calls-from-code) code and return its output | `OTEL_LOG_TOOL_CONTENT` |
+ Set the `otelHeadersHelper` key to the absolute path of an executable file or to a shell command line with arguments. On Windows, quote a path that contains spaces inside the JSON value.
+ * **Start a new session after you change the allowlist**: the telemetry export doesn't pick up [allowlist changes](https://code.claude.com/docs/en/cloud-environments.md#network-access) in a session that's already running. In a Claude Tag channel, send [`@Claude !restart`](https://claude.com/docs/claude-tag/users/commands#restart-a-stuck-or-wrong-context-session).
+ * `prompt.id`: UUID correlating a user prompt with all subsequent events until Claude Code clears or replaces it. See [Event correlation attributes](#event-correlation-attributes).
+ When a user submits a prompt, Claude Code may make multiple API calls and run several tools. The `prompt.id` attribute lets you tie all of those events back to the prompt that triggered them. More than one `user_prompt` event can carry the same `prompt.id`: an event with [`delivery.mode`](#user-prompt-event) set to `mid_turn` carries the `prompt.id` of the running [turn](https://code.claude.com/docs/en/glossary.md#turn).
+ | `prompt.id` | UUID v4 identifier linking all events produced while processing a user prompt |
+ | `message.uuid` | UUID of the message as persisted in the session transcript, the `~/.claude/projects/*/*.jsonl` files. Present on `assistant_response`, on `api_response_body`, and on [`user_prompt`](#user-prompt-event) except for command dispatches, which can produce zero or many messages. On `api_response_body`, and on an `assistant_response` event [without a `tool_use_id`](#assistant-response-event), this is the response's final transcript entry, which the next turn's `parentUuid` chains from. Requires Claude Code v2.1.274 or later on `api_response_body` |
+ To trace all activity triggered by a prompt, filter your events by a specific `prompt.id` value. This returns the user\_prompt events, any api\_request events, and any tool\_result events that occurred while processing that prompt.
+ An event with `delivery.mode` set to `mid_turn` records a prompt that Claude Code took from the queue during a [turn](https://code.claude.com/docs/en/glossary.md#turn), such as a [message queued while Claude runs tool calls](https://code.claude.com/docs/en/interactive-mode.md#when-claude-code-sends-what-you-queued). It carries that turn's [`prompt.id`](#event-correlation-attributes). If you join `user_prompt` events to other events on `prompt.id`, the result repeats that turn's rows for each `mid_turn` event: join only `user_prompt` events that have no `delivery.mode` attribute.
+ * `message.uuid`: UUID of the resulting user message, matching the persisted transcript entry. Absent on command dispatches, which can produce zero or many messages. On a `mid_turn` event, look for this value in the `attachment.source_uuid` of the transcript's `queued_command` attachment entries. Not every `mid_turn` event has such an entry.
+ * `delivery.mode`: `"mid_turn"` when Claude Code took the prompt from the queue during a turn. Not set when the prompt started a turn. Requires Claude Code v2.1.324 or later.
+ * `tool_input` (when `OTEL_LOG_TOOL_DETAILS=1`): JSON-serialized tool arguments, including for MCP tools. Values over 512 characters, deep nesting, and large collections are truncated, and the full payload is bounded to \~4 K characters. On v2.1.332 or later, the `message` argument of `SendUserMessage` and Cowork's `mcp__cowork__send_user_message` shows as `<N chars; not recorded>` unless you [include response text](#assistant-response-event).
+ * `enabled_via`: how the plugin was enabled: `"default-enable"`, `"org-policy"`, `"admin-install"`, `"seed-mount"`, or `"user-install"`. The `"admin-install"` value means the plugin is set to required or auto-install in [**Organization settings > Plugins & skills**](https://claude.ai/admin-settings/skills?tab=inventory), or on the **Plugins** or **Marketplaces** page in the newer layout. Before v2.1.246, Claude Code reported these plugins as `"user-install"` or `"seed-mount"`
+ * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. In safe mode, this event also fires for plugins that don't load. Requires Claude Code v2.1.169 or later
+ To capture MCP server activity with call detail, enable the logs exporter and set `OTEL_LOG_TOOL_DETAILS=1`.
+ MCP operations then produce structured events with details such as the server name, tool name, and call arguments alongside the standard identity attributes:
+ | `tool_result` | MCP tool calls that ran without being interrupted, with `tool_name` and `mcp_server_scope`, a `tool_parameters` payload containing `mcp_server_name` and `mcp_tool_name`, and a `tool_input` payload containing the call arguments |
+ For detection rules, the following table lists signals with the event and attributes to query:
+ For sessions that export to the [Enterprise Admin Console's collector](#administrator-configuration), skip these steps and forward events to your SIEM from that collector.
+ * In [Code Mode](https://code.claude.com/docs/en/code-mode.md#trace-calls-from-code), review `OTEL_LOG_TOOL_CONTENT` and `OTEL_LOG_TOOL_DETAILS` separately from raw bodies. With either set, your backend can receive output that code read but didn't return to Claude, which the bodies can lack
```

### CHANGELOG.md (telemetry lines only)

<https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

- Changed: 31 telemetry-related line(s) (and 952 other changed line(s) not shown)

```diff
+ - Windows: Fixed long Bash commands being cut short in Git Bash, and improved error notes and `cd` into temp folders, on Bedrock, Vertex, Foundry, gateway sign-ins, and with telemetry off
+ - Improved MCP tool calls after compaction on third-party providers or with telemetry or feature flags turned off: Claude now knows which tools it had loaded and can load them again
+ - Self-hosted runner: Changed a session re-opened with nothing to run to be released at `--release-idle-session-min` if that is sooner; a `ready_idle_sessions` metric counts such sessions
+ - Fixed managed settings' OpenTelemetry metric temporality being ignored when Anthropic's Enterprise Admin Console sets the telemetry collector
+ - Fixed a resumed conversation sometimes missing its last messages after a crash or kill in Anthropic API sessions with no feature flags loaded, such as with telemetry off
+ - Added `source` and `via` to the `session.stop` mod event, saying who sent the Stop and how it arrived
+ - Added an `Interrupt` hook event that fires when a turn is interrupted and says whether a person, another session or the system stopped it
+ - Changed Claude Code to treat ssh.bitbucket.org as Bitbucket Cloud: sessions name bitbucket.org as their source, `--teleport` matches them, and OpenTelemetry repository attributes report bitbucket.org
+ - Changed the Telemetry row of `/status` to say what the session is set to send to your organization's collector, since it can't tell whether the data arrived
+ - Self-hosted runner: Added `--health-host 127.0.0.1` to the orchestrator, for its health and metrics pages
+ - Fixed a plugin's SessionStart hook being skipped in terminal and background sessions when the plugin finished loading after the session started; a mod on that event can now hear it twice
+ - Fixed a failing telemetry collector or signal on the Claude apps gateway dropping exports to other collectors and signals and repeatedly delaying model requests
+ - Fixed OTLP/HTTP exports in Claude Desktop sessions still sending an expired sign-in token after the token was renewed
+ - Fixed MCP servers causing high CPU use when they ask for a zero retry delay and keep closing their event stream, and memory growing each time a connection drops and reconnects
+ - Fixed `/hooks` showing no hooks for an event whose plugin hooks have a matcher it does not take
+ - Improved adding a GitHub event to a cloud scheduled task: Claude now knows the request's fields and events, so fewer attempts fail
+ - Changed auto-compact's per-model auto setting to near 400K on most current 1M models, `-p` and SDK runs too (rolling out; on now with third-party providers or telemetry off); see `/autocompact`
+ - Changed `/design-sync` to say why when a session can't publish your design system to Claude, and to publish with telemetry off too
+ - [VSCode] Fixed the extension's background helper process counting as a session in the `claude_code.session.count` metric and admins' usage analytics
+ - [VSCode] Fixed chats losing your shell's `OTEL_EXPORTER_OTLP_ENDPOINT` when a window reopens on a Claude Code chat with GitHub Copilot Chat on and its OpenTelemetry export off
+ - [VSCode] Improved background work in the new look: a Show output link opens live output and Stop, rows name the command, and monitor events show the line caught
+ - [Claude Tag] Fixed typing a date in the Hour field on the Network events tab of Claude Tag's Activity page; each keystroke was rewritten and could leave the wrong date
+ - Added the ability for any mod to send its own records to your OpenTelemetry collector, as `claude_code.plugin_event`
+ - Added a `session.load` event for `/resume`, `/clear`, `/branch` and `/rewind` that a mod can veto; hooks on `*` or `session.*` now hear it
+ - Added a `session.state` event for mods (busy, waiting, idle), with `state` on `$.session.info()`; existing `*` and `session.*` hooks start hearing it
+ - Added the `ui.key` mod event: in the terminal, a hook that names it can pass on or take a key pressed at the prompt, in a pane or above the prompt, or swap it for an editing or moving action
+ - Added `agentId` and `tool_use_id` to `next.origin` on a mod noun's events, so a hook can tell which subagent or tool call asked
+ - Remote Control: Fixed high CPU use when the event stream kept rejecting fresh credentials, and a Stop from another device applying a second time after a running session reconnected
+ - Fixed memory growing by gigabytes in long sessions with OpenTelemetry content logging on, most of all while the collector is slow or down
+ - Changed Code Mode to be available in sessions that have OpenTelemetry tracing on; each tool call that its code makes now gets its own spans
+ - [VSCode] Fixed Claude Code restarting and re-running SessionStart hooks in a new chat with GitHub Copilot Chat on and OpenTelemetry export off, or when an extension sets a variable to the same value
```

## Codex

Read by: `src/otlpParser.ts`, `src/spanSummarizer.ts`, `src/otelTraceKeys.ts`

### codex-rs/otel crate and the otel config

<https://github.com/openai/codex>

- 9 commit(s) touched `codex-rs/otel`, `codex-rs/core/src/config/otel.rs`, `codex-rs/core/src/otel_init.rs`:
  - 2026-12-04 [`d73145b`](https://github.com/openai/codex/commit/d73145b0f9e0c87b7d16578af4283890a0ce563b) Allow colons in metric tag values (#65782)
  - 2026-12-03 [`1e4364f`](https://github.com/openai/codex/commit/1e4364fc73d16394ada603b3d7fb5618c53fe637) Track world-state contributor latency before first sampling (#65403)
  - 2026-12-02 [`ce1c27a`](https://github.com/openai/codex/commit/ce1c27aa01f8806c45ccc0e573e991126e2cce63) Link accepted steer requests to active turn spans (#65315)
  - 2026-12-02 [`ba4148f`](https://github.com/openai/codex/commit/ba4148faafaa9868d6b0fa74b570ec97ad0869c4) Continue MCP callback traces into Guardian reviews (#65254)
  - 2026-12-02 [`6adca62`](https://github.com/openai/codex/commit/6adca62116a3cf3ecb36bc1c815df5b848b6e0f6) Measure model catalog lookups and HTTP GET attempts (#65123)
  - 2026-12-01 [`47e1cf4`](https://github.com/openai/codex/commit/47e1cf4fe4d25f814879cd0422f1e6529000149d) Link startup prewarm to the first turn's OpenTelemetry trace (#65105)
  - 2026-12-01 [`808630f`](https://github.com/openai/codex/commit/808630f1b3c7b23206b6476360a43857d6c0ba7e) Allow OTLP HTTP exports to approved destinations (#65070)
  - 2026-12-01 [`9f02599`](https://github.com/openai/codex/commit/9f02599a9a6cd6c8f5b5fc87aa1a224225521607) Add `stop_agent` for multi-agent V3 (#65061)
  - 2026-11-30 [`9b64b43`](https://github.com/openai/codex/commit/9b64b432076a135b3d9f5a743b1d23ad7dbb4d2c) Record pre-sampling overhead in turn telemetry (#64799)

### codex-rs/otel/README.md (events, attributes, config keys)

<https://raw.githubusercontent.com/openai/codex/main/codex-rs/otel/README.md>

- No change.

## GitHub Copilot (Chat)

Read by: `src/spanSummarizer.ts`, `src/otlpIngest.ts`

### OTel service, GenAI attributes and events, monitoring docs

<https://github.com/microsoft/vscode-copilot-chat>

- No commits.

## GitHub Copilot (CLI)

Read by: `src/logReader.ts`

### changelog.md (telemetry lines only); the CLI itself is closed source

<https://raw.githubusercontent.com/github/copilot-cli/main/changelog.md>

- Changed: 3 telemetry-related line(s) (and 318 other changed line(s) not shown)

```diff
+ - Set COPILOT_OTEL_FILE_EXPORTER_MAX_BYTES to opt in to size-based rollover for local OpenTelemetry exports. Archives are never deleted automatically.
+ - Restore OpenTelemetry trace and metric exports from `copilot -p` to configured files and OTLP/HTTP collectors.
+ - Keep words separated in the terminal window or tab title when the first message spans multiple lines.
```

## OpenCode

_TraceRoost reads OpenCode's SQLite database, not its (experimental, undocumented) OTel export. This watches the export so we know when it is worth ingesting._

Read by: `src/logReader.ts`

### packages/util observability (OTLP export)

<https://github.com/anomalyco/opencode>

- 2 commit(s) touched `packages/util/src/observability`, `packages/util/src/observability.ts`:
  - 2026-12-02 [`988d525`](https://github.com/anomalyco/opencode/commit/988d525ba635a79cecee33dd1021dcaf2f25b170) fix(core): clear parent span on long-lived background builds and fibers (#67645)
  - 2026-12-02 [`157294f`](https://github.com/anomalyco/opencode/commit/157294f9d76875e5365be578c8767f2b1b029b7d) fix(util): switch tracing to Effect OtlpTracer (#67625)

## Cursor

_Nothing public to watch: Cursor's OpenTelemetry export is enterprise-only and its CLI is closed source. Add a source here when one appears._

Read by: `src/logReader.ts`

No sources watched.

---

Snapshots and past reports: https://github.com/traceroost/core/tree/otel-watch

