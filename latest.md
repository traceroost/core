# OpenTelemetry upstream watch: 2026-12-21

## Claude Code

Read by: `src/spanSummarizer.ts`, `src/claudeTurnJoin.ts`, `src/otlpIngest.ts`, `src/otelTraceKeys.ts`

### Monitoring docs (metrics, events, span attributes)

<https://code.claude.com/docs/en/monitoring-usage.md>

- Changed: 80 line(s)

```diff
- ```bash theme={null}
- | `OTEL_LOG_TOOL_DETAILS` | Enable logging of tool parameters and input arguments in tool events and trace span attributes: Bash commands, MCP server and tool names, skill names, user-authored workflow names, and tool input. Also enables custom, plugin, and MCP command names on `user_prompt` events, and real agent, skill, plugin, and MCP server and tool names on the [cost and token counters](#cost-counter) (default: disabled). For Claude Desktop's built-in servers, in sessions Claude Desktop owns, `mcp_server_name`/`mcp_tool_name` emit on `tool_decision`/`tool_result` even with the flag off. The exception requires Claude Code v2.1.214 or later | `1` to enable |
- When tracing is active, Bash and PowerShell subprocesses automatically inherit a `TRACEPARENT` environment variable containing the W3C trace context of the active tool execution span. This lets any subprocess that reads `TRACEPARENT` parent its own spans under the same trace, enabling end-to-end distributed tracing through scripts and commands that Claude runs.
- When tracing is active and Claude Code is connected directly to the Anthropic API, each model request carries a W3C `traceparent` header set to the `claude_code.llm_request` span's context, and the API's `traceresponse` header is recorded as a span link. Together these connect Claude Code's client-side spans to the server-side trace through any compliant intermediary. Outbound HTTP MCP requests carry `traceparent` the same way. The header is not sent to third-party providers.
- By default, the `traceparent` header on model and HTTP MCP requests is sent only when `ANTHROPIC_BASE_URL` is unset or points at the Anthropic API, since some proxies reject unrecognized headers. The subprocess `TRACEPARENT` variable is controlled by the same switch for consistency. If you run Claude Code through a custom `ANTHROPIC_BASE_URL` proxy and want trace context propagated, set `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1`.
- A record emitted while an interaction is active carries the interaction span's IDs, even when Claude Code emits it outside the span's async context, such as in a permission prompt callback or for a record buffered during startup and exported later. A record emitted with no active interaction span carries the inbound `TRACEPARENT` IDs directly.
- Tool spans have two child spans of their own: one for the time spent waiting on a permission decision and one for the execution itself. When the Agent tool, or legacy Task tool, spawns a subagent, the subagent's API and tool spans nest under the parent's `claude_code.tool` span.
-     ├── claude_code.tool.execution
-     └── (Agent tool) subagent claude_code.llm_request / claude_code.tool spans
- | `input_tokens` | Input token count from the API usage block. Excludes tokens read from or written to the prompt cache, which are reported in `cache_read_tokens` and `cache_creation_tokens` | |
- | `request_id` | API request ID. Same value as the `request_id` [event correlation attribute](#event-correlation-attributes) | |
- Each retry attempt is also recorded as a `gen_ai.request.attempt` span event with `attempt` and `client_request_id` attributes.
- | `result_tokens` | Approximate token size of the tool result | |
- To see which remote machine a [Desktop SSH session](https://code.claude.com/docs/en/desktop.md#ssh-sessions) ran on, either set [`OTEL_RESOURCE_INCLUDE_HOST=1`](#identify-the-machine-a-session-ran-on) or [name each machine in a custom attribute](#name-each-remote-machine-in-a-custom-attribute). Choose the custom attribute if you need the name on metric datapoints: with `OTEL_RESOURCE_INCLUDE_HOST=1`, `host.name` appears in the resource block only.
- Set `OTEL_RESOURCE_INCLUDE_HOST` on the remote machine, in the `env` block that turns telemetry on, in the [managed settings file the session reads](https://code.claude.com/docs/en/desktop.md#managed-settings). The [copy of Claude Code that the session runs](https://code.claude.com/docs/en/desktop.md#files-and-processes-on-the-remote-machine) must be v2.1.326 or later. If `host.name` and `host.id` don't arrive, see [Troubleshoot missing host attributes](#troubleshoot-missing-host-attributes).
- * **Something else already sets the variable**: in a session that the desktop app starts, a variable already set in the launch environment [takes precedence over settings files](https://code.claude.com/docs/en/settings-reference.md#how-env-values-interact-with-your-shell). The [debug log](https://code.claude.com/docs/en/debug-your-config.md) can name an ignored variable. When a third-party Desktop deployment [names an OTLP endpoint](#how-managed-settings-lock-the-otlp-destination) in the environment it provides, that environment carries Desktop's own `OTEL_RESOURCE_ATTRIBUTES`.
- Incremented at the start of each session. To count people instead, see [Usage monitoring](#usage-monitoring).
- Incremented after each API request.
- Incremented after each API request.
- The `agent.name`, `skill.name`, `plugin.name`, `mcp_server.name`, and `mcp_tool.name` attributes each redact some names to a `"custom"` or `"third-party"` placeholder by default. If you set `OTEL_LOG_TOOL_DETAILS=1`, they carry the real names instead. Before v2.1.273, the cost and token counters and the `api_request`, `api_error`, and `api_refusal` events carried the redacted values even with `OTEL_LOG_TOOL_DETAILS=1` set.
- * `skill.name`: Skill active for the request, set by the Skill tool or a `/` command, or inherited by a spawned subagent. Built-in, bundled, user-defined, and official-marketplace plugin skill names appear verbatim. Third-party plugin skill names are replaced with `"third-party"`. Absent when no skill is active.
- * `plugin.name`: Owning plugin when the active skill or subagent is provided by a plugin, or the plugin whose `$.model` call made the request. Official-marketplace plugin names appear verbatim. Third-party plugin names are replaced with `"third-party"`. Absent for other requests.
- * `mcp_server.name`: MCP server whose tool result this request consumed. Built-in, claude.ai-proxied, and official-registry server names appear verbatim. User-configured server names are replaced with `"custom"`. Absent when the request consumed no MCP tool result. Before v2.1.222, Claude Code set this attribute on every request after an MCP tool call, not only on requests that consumed a tool result, so dashboards that aggregate it show a step down after you upgrade.
- * `mcp_tool.name`: MCP tool whose result this request consumed, with the same redaction and version behavior as `mcp_server.name`, except that it can read `"custom"` when `mcp_server.name` shows a `plugin_<plugin>_<server>` name. Absent when the request consumed no MCP tool result.
- Incremented when user accepts or rejects Edit, Write, or NotebookEdit tool usage.
- * `decision`: User decision (`"accept"`, `"reject"`)
- | `request_id` | Server-assigned ID of the API request, read from the `request-id` response header, such as `req_011...`. On a response with no `request-id` header, as on [Amazon Bedrock](https://code.claude.com/docs/en/amazon-bedrock.md), the value comes from the `x-amzn-requestid` header instead. Present on `api_request`, `api_error`, `api_refusal`, `assistant_response`, `api_response_body`, [`tool_result`](#tool-result-event), and [`tool_decision`](#tool-decision-event) when the response carries either header. Matches the same attribute on the `llm_request` trace span. The `x-amzn-requestid` source requires Claude Code v2.1.282 or later |
- | `client_request_id` | Client-generated UUID sent as the `x-client-request-id` request header. Present on `api_request` and `api_error` on first-party API connections; absent on third-party provider backends and when the request was retried through the non-streaming fallback. Pairs a request with its response and remains available for failures such as timeouts that never produced a server `request_id`. Matches the same attribute on the `llm_request` trace span |
- Logged for each API request to Claude.
- * `has_category`: `true` when the API response carried a `stop_details.category` of `"cyber"`, `"bio"`, `"frontier_llm"`, or `"reasoning_extraction"`. `false` when the response carried no category or a value outside that set. Absent when `server_fallback_hop` is `true`, because hop blocks don't carry `stop_details`.
- * `category`: The `stop_details.category` value from the API response. One of `"cyber"`, `"bio"`, `"frontier_llm"`, or `"reasoning_extraction"`. Only present when `OTEL_LOG_TOOL_DETAILS=1` is set and `has_category` is `true`.
- Logged when a tool permission decision is made (accept/reject).
- To see refused tool calls, query [`tool_decision`](#tool-decision-event) events, which show that a call was refused but not always which check refused it.
- * `plugin.name` (when `is_plugin` is `true`): Name of the plugin that provides the server. For third-party plugins this is the literal string `"third-party"` unless `OTEL_LOG_TOOL_DETAILS=1`; this protects third-party plugin names from appearing in logs by default. Plugins from official Anthropic sources are always identified by name. The `plugin_id_hash` and `plugin.name` attributes flow to your own monitoring backend and are not sent to Anthropic
- Claude Code counts each streaming response toward the cost and token metrics exactly once, including when a gateway or proxy behind `ANTHROPIC_BASE_URL` streams usage progressively across multiple frames.
- Claude Code retries failed API requests internally and emits a single `claude_code.api_error` event only after it gives up, so the event itself is the terminal signal for that request. Intermediate retry attempts are not logged as separate events.
- To distinguish a session that recovered from one that stalled, group events by `session.id` and check whether a later `api_request` event exists after the error.
- When Claude Code authenticates with a direct API key, or against Amazon Bedrock, Google Cloud's Agent Platform, or Microsoft Foundry, there is no Claude account in the session and only `user.id` and `session.id` are populated. In these deployments, attach user identity yourself with `OTEL_RESOURCE_ATTRIBUTES`, set per user through the [managed settings](#administrator-configuration) file or a launch wrapper. Claude apps gateway sessions need none of this: see [Standard attributes](#standard-attributes) for the identity their exports carry.
- export OTEL_RESOURCE_ATTRIBUTES="enduser.id=jdoe@example.com,enduser.directory_id=S-1-5-21-..."
- | Commands run and files touched | `tool_result` (executed) or `tool_decision` (rejected) with `OTEL_LOG_TOOL_DETAILS=1` | `tool_parameters`; `tool_input` (`tool_result` only) |
+ ```json theme={null}
+ {
+   "env": {
+   }
+ }
+ | `OTEL_LOG_TOOL_DETAILS` | Enable logging of tool parameters in tool events and span attributes: Bash commands, [MCP server and tool names](#audit-mcp-activity), skill names, user-authored workflow names, and tool input (default: disabled). Some span attributes, such as `tool_name`, carry MCP server and tool names whatever you set. In [sessions Claude Desktop owns](#tool-decision-event), `tool_decision`/`tool_result` events still include `mcp_server_name`/`mcp_tool_name` for its in-process servers. See [other details it adds](#security-and-privacy) | `1` to enable, `0` to hide third-party plugin and skill names that can appear in [`plugin.name` and `skill.name`](#cost-counter) when unset |
+ When tracing is active, Claude Code can pass W3C trace context to the services and commands it calls, so they can add their own spans to Claude Code's trace:
+ * **Model requests**: Claude Code adds the `traceparent` header to requests from your conversation and subagents sent directly to the Anthropic API, or to Claude Platform on AWS with `ANTHROPIC_AWS_BASE_URL` unset. On Amazon Bedrock, Google Cloud's Agent Platform, Microsoft Foundry, or Claude Platform on AWS with `ANTHROPIC_AWS_BASE_URL` set, add it by setting `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1`. The header contains the `claude_code.llm_request` span's context.
+ * **MCP requests over `http` or `sse`**: by default, Claude Code adds the `traceparent` header to these requests only when `ANTHROPIC_BASE_URL` is unset or points at the Anthropic API.
+ * **Local commands**: by default, Claude Code sets the `TRACEPARENT` environment variable only when `ANTHROPIC_BASE_URL` is unset or points at the Anthropic API. Commands that get it include Bash, PowerShell, hook, and status line commands. For a Bash or PowerShell command that Claude runs, the variable contains the `claude_code.tool.execution` span's context.
+ If `ANTHROPIC_BASE_URL` points at a proxy that accepts unrecognized headers, set `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1` to pass trace context to model requests, `http` and `sse` MCP requests, and local commands.
+ Tool spans have two child spans of their own: one for the time spent waiting on a permission decision and one for the execution itself. When the Agent tool, or legacy Task tool, spawns a subagent, the subagent's API and tool spans nest under that tool call's `claude_code.tool.execution` span.
+     └── claude_code.tool.execution
+         └── (Agent tool) subagent claude_code.llm_request / claude_code.tool spans
+ #### Span IDs on events
+ To match a [`tool_decision`](#tool-decision-event) or [`tool_result`](#tool-result-event) event to its `claude_code.tool` span, join on the `tool_use_id` attribute.
+ With [tracing](#traces-beta) on, an [event](#events) emitted while a span is active carries that span's `trace_id` and `span_id`.
+ For example, these events carry the following spans' IDs:
+ * **`tool_decision`**: the tool call's `claude_code.tool.blocked_on_user` span, when a permission rule, the permission mode, an answer to a permission prompt in the terminal, or an Agent SDK [`canUseTool` callback](https://code.claude.com/docs/en/agent-sdk/user-input) decides the call
+ * **`tool_result` in the main session, outside [subagents](https://code.claude.com/docs/en/sub-agents.md) and [Code Mode](https://code.claude.com/docs/en/code-mode.md)**: the `claude_code.interaction` span
+ In Agent SDK and `claude -p` sessions with `TRACEPARENT` set in the environment, an event emitted with no active span carries the IDs from that variable.
+ | `input_tokens` | Input token count. Excludes tokens read from or written to the prompt cache, which are reported in `cache_read_tokens` and `cache_creation_tokens` | |
+ | `request_id` | API request ID of the final attempt. Same value as that attempt's `request_id` [event correlation attribute](#event-correlation-attributes) | |
+ | `refusal_category` | [Category](#api-refusal-event) of a refused request, when available. Requires Claude Code v2.1.341 or later | |
+ Each retry attempt is also recorded as a `gen_ai.request.attempt` span event with `attempt` and `client_request_id` attributes. From v2.1.349, when Claude Code logs several [`api_request` events](#api-request-event) for one request's attempts, each token count on the `claude_code.llm_request` span is the sum across those events.
+ To see which remote machine a [Desktop SSH session](https://code.claude.com/docs/en/desktop-ssh.md) ran on, either set [`OTEL_RESOURCE_INCLUDE_HOST=1`](#identify-the-machine-a-session-ran-on) or [name each machine in a custom attribute](#name-each-remote-machine-in-a-custom-attribute). Choose the custom attribute if you need the name on metric datapoints: with `OTEL_RESOURCE_INCLUDE_HOST=1`, `host.name` appears in the resource block only.
+ Set `OTEL_RESOURCE_INCLUDE_HOST` on the remote machine, in the `env` block that turns telemetry on, in the [managed settings file the session reads](https://code.claude.com/docs/en/desktop.md#managed-settings). The [copy of Claude Code that the session runs](https://code.claude.com/docs/en/desktop-ssh-admin.md#files-and-processes-on-the-remote-machine) must be v2.1.326 or later. If `host.name` and `host.id` don't arrive, see [Troubleshoot missing host attributes](#troubleshoot-missing-host-attributes).
+ * **Something else already sets the variable**: in a session that the desktop app starts, a variable already set in the launch environment [can take precedence over settings files](https://code.claude.com/docs/en/settings-reference.md#how-env-values-interact-with-your-shell). The [debug log](https://code.claude.com/docs/en/debug-your-config.md) can name an ignored variable. When a third-party Desktop deployment [names an OTLP endpoint](#how-managed-settings-lock-the-otlp-destination) in the environment it provides, that environment carries Desktop's own `OTEL_RESOURCE_ATTRIBUTES`.
+ | `ccr.environment.id` | Environment ID, such as `ccpool_...`, on sessions that run in a [self-hosted environment](https://code.claude.com/docs/en/self-hosted-environments). Requires Claude Code v2.1.341 or later | Included when available |
+ | `ccr.runner.id` | ID of the [self-hosted runner](https://code.claude.com/docs/en/self-hosted-environments#runner-lifecycle) that runs the session. Requires Claude Code v2.1.341 or later | `OTEL_METRICS_INCLUDE_SESSION_ID` (default: true) |
+ Incremented at the start of each session. To count active users instead, see [Usage monitoring](#usage-monitoring).
+ Incremented after API requests. If you use credentials such as an API key, [cloud account](https://code.claude.com/docs/en/third-party-integrations.md), or Enterprise `/login` sign-in, the counter includes [Claude Code's own auto mode classifier requests](https://code.claude.com/docs/en/auto-mode-classifier-billing.md#find-classifier-requests-in-your-usage-data) on v2.1.326 and later. In that case, your totals can step up after you upgrade.
+ The `agent.name`, `skill.name`, `plugin.name`, `mcp_server.name`, and `mcp_tool.name` attributes can replace a name with a `"custom"` or `"third-party"` placeholder. If you set `OTEL_LOG_TOOL_DETAILS=1`, they carry the real names instead. Before v2.1.273, the cost and token counters and the `api_request`, `api_error`, and `api_refusal` events carried the redacted values even with `OTEL_LOG_TOOL_DETAILS=1` set.
+ * `skill.name`: Skill active for the request, set by the Skill tool or a `/` command, or inherited by a spawned subagent. Built-in, bundled, user-defined, and official-marketplace plugin skill names appear verbatim. Third-party plugin skill names can be replaced with `"third-party"`, as described under `plugin.name`. Absent when no skill is active.
+ * `plugin.name`: Owning plugin when the active skill or subagent is provided by a plugin, or the plugin whose `$.model` call made the request. Official-marketplace plugin names appear verbatim. Third-party plugin names can be replaced with `"third-party"`. Absent for other requests.
+   * From v2.1.348, names of third-party plugins and their skills can appear verbatim in `plugin.name` and `skill.name` when `OTEL_LOG_TOOL_DETAILS` is unset. To hide third-party names in both attributes, set `OTEL_LOG_TOOL_DETAILS=0`.
+ * `mcp_server.name`: MCP server whose tool result this request consumed. Built-in, claude.ai-proxied, and official-registry server names appear verbatim. User-configured server names can be replaced with `"custom"`. Absent when the request consumed no MCP tool result.
+ * `mcp_tool.name`: MCP tool whose result this request consumed, with the same redaction as `mcp_server.name`, except that the tool name can read `"custom"` when `mcp_server.name` shows a `plugin_<plugin>_<server>` name. Absent when the request consumed no MCP tool result.
+ Incremented for the same requests as the [cost counter](#cost-counter).
+ Incremented on Edit, Write, and NotebookEdit permission decisions, including those by a permission mode, rule, or hook. Most Edit and Write calls that a `Read` or `Edit` deny rule refuses don't increment it.
… and 24 more
```

### CHANGELOG.md (telemetry lines only)

<https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

- Changed: 17 telemetry-related line(s) (and 431 other changed line(s) not shown)

```diff
+ - Fixed a queued message, a background task's report or an active `/goal` restarting work you had stopped, on Bedrock, Vertex and Foundry, or with telemetry off
+ - Remote Control: Fixed replies appearing only once finished, not as Claude writes them, when telemetry is off (`DISABLE_TELEMETRY` or `DO_NOT_TRACK`)
+ - Improved auto-compact on Bedrock, Vertex and Foundry, and with telemetry off: it no longer starts too late with code or non-English text, and Claude reads messages sent during it right after
+ - [VSCode] Changed Claude's tools for listing your open tabs and reading recent terminal commands to also work with telemetry off, and the first one also on Bedrock, Vertex and Foundry
+ - Added `OTEL_LOG_TOOL_NAMES` to log MCP, skill and plugin names, without tool inputs, in OpenTelemetry's tool, `skill_activated` and `plugin_loaded` events
+ - Fixed one very long message making every later message fail with "Prompt is too long" on Bedrock, Vertex, Foundry and gateways, and with telemetry off
+ - Fixed programs started by a stopped subagent staying alive, and a subagent's result getting lost after another agent messaged it, on Bedrock, Vertex and Foundry, or with telemetry off
+ - Changed commands over a minute old to move to the background when a subagent has a message, on Bedrock, Vertex and Foundry, or with telemetry off (not in `claude -p` or on self-hosted runners)
+ - Changed subscriptions to events from MCP servers to no longer end after 30 minutes in Remote Control, VS Code and Claude Desktop sessions
+ - Added subscribing to events from MCP servers (opt-in beta on Pro, Max and Ultra). See https://code.claude.com/docs/en/mcp, and share feedback at https://github.com/anthropics/claude-code/issues
+ - Fixed OpenTelemetry `api_request` events missing for stopped and retried replies, billed auto mode checks, background requests and startup checks; `request_status` marks a reply that ended early
+ - Fixed `cost_usd` on an OpenTelemetry `api_request` event including earlier tries; each try now has its own event, so add up every event for a total
+ - Fixed OpenTelemetry metrics leaving out background requests and replies cut off at a Claude apps gateway, and `llm_request` spans leaving out the tokens of retried, failed and stopped replies
+ - Fixed some Claude Desktop sessions sending telemetry without the `OTEL_RESOURCE_ATTRIBUTES` from managed settings
+ - Fixed OpenTelemetry export over gRPC with TLS to a collector set by IP address
+ - Changed OpenTelemetry cost, token and API request data, when you're signed in to Claude, to name third-party plugins and their skills; to keep those names out, set `OTEL_LOG_TOOL_DETAILS=0`
+ - Self-hosted runner: Added orchestrator metrics that show when every `spawn-runner` hook slot is busy, and failures that could not be reported to Anthropic
```

## Codex

Read by: `src/otlpParser.ts`, `src/spanSummarizer.ts`, `src/otelTraceKeys.ts`

### codex-rs/otel crate and the otel config

<https://github.com/openai/codex>

- 6 commit(s) touched `codex-rs/otel`, `codex-rs/core/src/config/otel.rs`, `codex-rs/core/src/otel_init.rs`:
  - 2026-12-20 [`942b33d`](https://github.com/openai/codex/commit/942b33d1cd45c7ebd06d529388b29282f7bab450) Let models select which additional context keys to inject eagerly (#69573)
  - 2026-12-19 [`2a2b041`](https://github.com/openai/codex/commit/2a2b04163ea87a6eb750136439166ad538b16403) Refresh the model catalog on per-model ETag mismatches (#69310)
  - 2026-12-17 [`03c1097`](https://github.com/openai/codex/commit/03c1097db439cadd6a23a25e44c18a8281738e5c) Support custom OTLP resource attributes in Codex config (#68881)
  - 2026-12-16 [`8e1f4d3`](https://github.com/openai/codex/commit/8e1f4d334a17ca609e725066db4340bf8f5e1a31) Report where and why secure Codex credential saves fail (#68677)
  - 2026-12-16 [`015531a`](https://github.com/openai/codex/commit/015531aff387310b31ec95621af70e9ad9ac1d57) Add a deduplicating SQLite store for rollout images (#68674)
  - 2026-12-15 [`44d9b87`](https://github.com/openai/codex/commit/44d9b87d1b68a6044fbaf5d62faff24747c27e37) Export OTLP exponential histograms alongside fixed-bucket histograms (#68308)

### codex-rs/otel/README.md (events, attributes, config keys)

<https://raw.githubusercontent.com/openai/codex/main/codex-rs/otel/README.md>

- Changed: 55 line(s)

```diff
+ ```toml
+ ```
+     resource_attributes: std::collections::HashMap::new(),
+ ### Custom resource attributes
+ Use one string-to-string map to attach resource metadata to explicitly configured
+ OTLP log, trace, and metric destinations (HTTP or gRPC):
+ [otel.resource_attributes]
+ "deployment.team.name" = "platform"
+ "deployment.environment.name" = "production"
+ These values appear on OTLP `ResourceLogs`, `ResourceSpans`, and
+ `ResourceMetrics`, not on individual records, spans, or metric data points.
+ They are not sent to Codex's built-in analytics exporter. Configuring resource
+ metadata does not enable any exporter or change analytics consent.
+ SDK resource detection is retained. Precedence, from highest to lowest, is:
+ Codex-owned built-ins, configured resource attributes, then SDK-detected attributes
+ (including `OTEL_RESOURCE_ATTRIBUTES`). `service.name`, `service.version`, `env`,
+ and `host.name` are reserved even on signals that do not emit all of them.
+ Metrics also preserve their detected `os` and `os_version` values. Omitting the
+ map leaves existing resources unchanged. Existing environment-variable handling
+ is preserved, but no environment variables or intermediary collector are required
+ to configure this map.
+ An empty attribute key is ignored with a startup warning; other valid entries
+ are retained. Values must be strings. Managed requirements can set individual
+ keys in the same map: higher-priority managed values win while unrelated user
+ keys remain editable. Built-in precedence still applies to managed metadata.
+ Treat these values as exported metadata and do not put credentials in them.
+ ### Additional context key logs
+ `codex.additional_context_key` records one event per submitted key on each
+ accepted request or steer (`key_source=additional_context`) and one per
+ registered section on each WorldState build (`key_source=world_state`).
+ Both paths log with the getter on or off. A submitted key and a section can
+ have the same name. The generated key index does not count as a submission.
+ Extension sections always report `can_defer=false` so their checkpoints
+ can advance even when they emit no text.
+ For coverage gaps, filter to `can_defer=true` and group by `slug` and
+ `selection`. Protected sections report `can_defer=false` and always use
+ normal rendering, even if the catalog omits them. `listed` and `unlisted`
+ describe membership in a configured list. `missing_list` means the field
+ was absent or null. Only eligible, unlisted or unconfigured keys can be
+ deferred when `getter_enabled=true`.
+ `value_bytes` is the exact UTF-8 length of a submitted value before
+ truncation, including zero for an empty value. WorldState sections have no
+ submitted value and omit the field. Logging never renders a section.
+ The event includes the key, client and session metadata, and available user
+ and account IDs. It omits values, entry names and emails. Keys stay out of
+ metric labels.
+ Record a histogram once. The OTLP provider keeps the original fixed buckets
+ (including custom boundaries) and exports a base-2 exponential histogram with
+ `v2` before the measurement. Examples include `codex.tool.call.v2.duration_ms`,
+ `codex.turn.v2.token_usage` and `exec_server_request_v2_duration_seconds`.
+ The two versions use independent readers with the same export interval and
+ shared OTLP transport. They arrive in separate requests, in either order, so
+ a collector can reject exponential histograms independently. Query
+ one version at a time to avoid double counting. Built-in Statsig exclusions
+ apply to both names. Host-owned global meters choose their own aggregation.
```

## GitHub Copilot (Chat)

Read by: `src/spanSummarizer.ts`, `src/otlpIngest.ts`

### OTel service, GenAI attributes and events, monitoring docs

<https://github.com/microsoft/vscode-copilot-chat>

- No commits.

## GitHub Copilot (CLI)

Read by: `src/logReader.ts`

### changelog.md (telemetry lines only); the CLI itself is closed source

<https://raw.githubusercontent.com/github/copilot-cli/main/changelog.md>

- Changed, but no line matched the telemetry pattern (80 line(s) differ).

## OpenCode

_TraceRoost reads OpenCode's SQLite database, not its (experimental, undocumented) OTel export. This watches the export so we know when it is worth ingesting._

Read by: `src/logReader.ts`

### packages/util observability (OTLP export)

<https://github.com/anomalyco/opencode>

- No commits.

## Cursor

_Nothing public to watch: Cursor's OpenTelemetry export is enterprise-only and its CLI is closed source. Add a source here when one appears._

Read by: `src/logReader.ts`

No sources watched.

---

Snapshots and past reports: https://github.com/traceroost/core/tree/otel-watch

