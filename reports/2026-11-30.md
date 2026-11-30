# OpenTelemetry upstream watch: 2026-11-30

## Claude Code

Read by: `src/spanSummarizer.ts`, `src/claudeTurnJoin.ts`, `src/otlpIngest.ts`, `src/otelTraceKeys.ts`

### Monitoring docs (metrics, events, span attributes)

<https://code.claude.com/docs/en/monitoring-usage.md>

- Changed: 25 line(s)

```diff
- | `OTEL_LOG_RAW_API_BODIES` | Emit the full Anthropic Messages API request and response JSON as `api_request_body` / `api_response_body` log events (default: disabled). Bodies include the entire conversation history. Enabling this implies consent to everything `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`, and `OTEL_LOG_TOOL_CONTENT` would reveal | `1` for inline bodies truncated at the content limit (60 KB by default), or `file:<dir>` for untruncated bodies on disk with a `body_ref` pointer in the event |
- * A Read that returns anything other than file text, such as an image, a PDF, or a re-read of a file whose contents haven't changed
- | `message.uuid` | UUID of the message as persisted in the session transcript, the `~/.claude/projects/*/*.jsonl` files. Present on `assistant_response`, on `api_response_body`, and on `user_prompt` except for command dispatches, which can produce zero or many messages. On `assistant_response` and `api_response_body`, this is the response's final transcript entry, which the next turn's `parentUuid` chains from. Requires Claude Code v2.1.274 or later on `api_response_body` |
- * `tool_use_id` on `tool_result` and `tool_decision` events, and on `safety_event` events except those for the [end of a turn](#safety-event)
- Logged after each API request that returns text content from the model. Only the response's text blocks are included; thinking blocks and tool-use blocks are excluded.
- * `request_id`: API request ID, described under [Event correlation attributes](#event-correlation-attributes)
- * `message.uuid`: UUID of the response's final transcript entry. An API response is persisted as one transcript entry per content block; this is the last one, which the next turn's `parentUuid` chains from.
- Logged when an official-marketplace plugin hook emits per-invocation metrics. Only plugins installed from an official Anthropic marketplace can emit these. Third-party marketplace plugins and user-configured hooks don't emit to this event. Use this event to monitor plugin behavior such as finding rates, costs, and durations from your own observability stack.
-   * `"_OTHER"`: the Claude apps gateway managed settings load failed for another reason
- * Raw Anthropic Messages API request and response bodies are not logged by default. To include them, set `OTEL_LOG_RAW_API_BODIES` in your shell, user settings, or managed settings. It's ignored in [project and local settings](https://code.claude.com/docs/en/settings-reference.md#variables-claude-code-ignores-in-env). The bodies contain the full conversation history, including the system prompt, every prior user and assistant turn, and tool results, so enabling this implies consent to everything the other `OTEL_LOG_*` content flags would reveal. Claude Code always redacts Claude's extended-thinking content from these bodies, regardless of other settings. The value you set determines how Claude Code delivers the bodies:
+ | `OTEL_LOG_RAW_API_BODIES` | Emit the full Anthropic Messages API request and response JSON as `api_request_body` / `api_response_body` log events (default: disabled). Bodies can include the entire conversation history. Enabling this implies consent to everything `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`, and `OTEL_LOG_TOOL_CONTENT` would reveal | `1` for inline bodies truncated at the content limit (60 KB by default), or `file:<dir>` for untruncated bodies on disk with a `body_ref` pointer in the event |
+ * A Read that returns anything other than file text, such as an image or a PDF
+ | `message.uuid` | UUID of the message as persisted in the session transcript, the `~/.claude/projects/*/*.jsonl` files. Present on `assistant_response`, on `api_response_body`, and on `user_prompt` except for command dispatches, which can produce zero or many messages. On `api_response_body`, and on an `assistant_response` event [without a `tool_use_id`](#assistant-response-event), this is the response's final transcript entry, which the next turn's `parentUuid` chains from. Requires Claude Code v2.1.274 or later on `api_response_body` |
+ * `tool_use_id` on `tool_result` and `tool_decision` events, on [`assistant_response`](#assistant-response-event) events for messages sent with a tool, and on `safety_event` events except those for the [end of a turn](#safety-event)
+ An `assistant_response` event holds either the text of an API response or a message that Claude wrote to the user by calling a tool. The `tool_use_id` attribute tells you which:
+ * **Text reply, no `tool_use_id`**: logged after each API request that returns text content from the model. Only the response's text blocks are included; thinking blocks and tool-use blocks are excluded.
+ * **Message sent with a tool, has `tool_use_id`**: `response` holds the message text from a successful call to `SendUserMessage` or Cowork's `mcp__cowork__send_user_message`. Claude Code logs the event before [`PostToolUse`](https://code.claude.com/docs/en/hooks#posttooluse) hooks run. Requires Claude Code v2.1.332 or later.
+ You receive `assistant_response` events with `tool_use_id` only while you include response text, as described under `response`.
+ * `request_id`: API request ID, described under [Event correlation attributes](#event-correlation-attributes). On an event with `tool_use_id`, this is the ID of the API response that held the call. When that response also has text, both kinds of event share one `request_id`
+ * `tool_use_id`: Present only on an event for a message sent with a tool. Same value as on the call's [tool result event](#tool-result-event)
+ * `message.uuid`: UUID of a transcript entry. An API response is persisted as one transcript entry per content block. For a text reply, this is the last one, which the next turn's `parentUuid` chains from. For an event with `tool_use_id`, this is the entry that holds the tool call.
+ Logged when an official-marketplace plugin hook emits per-invocation metrics. Only plugins installed from an official Anthropic marketplace can emit these. Use this event to monitor plugin behavior such as finding rates, costs, and durations from your own observability stack.
+   * `"_OTHER"`: a cause that has no dedicated value, such as a gateway settings load that failed for another reason
+ * Raw Anthropic Messages API request and response bodies aren't logged by default. To include them, set `OTEL_LOG_RAW_API_BODIES` in your shell, user settings, or managed settings. It's ignored in [project and local settings](https://code.claude.com/docs/en/settings-reference.md#variables-claude-code-ignores-in-env).
+   The bodies can contain the full conversation history, including the system prompt, every prior user and assistant turn, and tool results. Enabling this implies consent to everything the other `OTEL_LOG_*` content flags would reveal. Claude Code always redacts Claude's extended-thinking content from these bodies, regardless of other settings. The value you set determines how Claude Code delivers the bodies:
```

### CHANGELOG.md (telemetry lines only)

<https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

- Changed: 8 telemetry-related line(s) (and 279 other changed line(s) not shown)

```diff
+ - Added a `PreSkillShellCommand` hook event that can refuse a skill or command's inline shell commands as it loads; on 2.1.331 and older, a settings file naming it opens a dialog at start
+ - Added an OpenTelemetry `assistant_response` event for text Claude sends through SendUserMessage or Cowork's message tool, when response logging is on
+ - Fixed SSE MCP servers hanging or refusing every tool call after their event stream was cut and came back on a new endpoint or not at all, until reconnected by hand
+ - Fixed OpenTelemetry reporting a failed `mcp_server_connection` event at each start for a built-in server that isn't turned on for the account
+ - Changed SDK and `claude -p` mid-turn messages to count as the user's where feature flags aren't fetched, as on clouds or with telemetry off, from Opus 4.8 on; mark relayed text `isSynthetic: true`
+ - Changed the default OpenTelemetry `service.name` of desktop Code tab sessions to `claude-code-desktop`; update filters keyed on `claude-code`, or set `OTEL_SERVICE_NAME` to keep the old name
+ - Changed OpenTelemetry `tool_input` to show only the length of text sent through SendUserMessage or Cowork's message tool, unless response logging is on (`OTEL_LOG_ASSISTANT_RESPONSES=1`)
+ - Added `gen_ai.usage.*`, `gen_ai.response.model` and `gen_ai.operation.name` to `claude_code.llm_request` trace spans; `gen_ai.usage.input_tokens` includes prompt cache tokens
```

## Codex

Read by: `src/otlpParser.ts`, `src/spanSummarizer.ts`, `src/otelTraceKeys.ts`

### codex-rs/otel crate and the otel config

<https://github.com/openai/codex>

- 3 commit(s) touched `codex-rs/otel`, `codex-rs/core/src/config/otel.rs`, `codex-rs/core/src/otel_init.rs`:
  - 2026-11-25 [`ba4e278`](https://github.com/openai/codex/commit/ba4e278273d3249c7846dec3b0d4dc5da56f9458) Raise the per-value additional context limit to 10,000 tokens (#63843)
  - 2026-11-24 [`4430861`](https://github.com/openai/codex/commit/44308610ef5cbc03d149707735878b0c8743b2df) Measure initial output collection time for `exec_command` (#63695)
  - 2026-11-23 [`69477b3`](https://github.com/openai/codex/commit/69477b3a77ed17eb207d2c9da7354b9a3a704114) Specialize blocking OTLP/HTTP providers for single-signal export (#63406)

### codex-rs/otel/README.md (events, attributes, config keys)

<https://raw.githubusercontent.com/openai/codex/main/codex-rs/otel/README.md>

- Changed: 1 line(s)

```diff
-     codex_home: std::path::PathBuf::from("/tmp"),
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

- Changed: 10 telemetry-related line(s) (and 478 other changed line(s) not shown)

```diff
+ - Sub-agent events in a session's event log now record when they happened (`occurredAt`), not only when they reached the main session.
+ - Resuming a session no longer attributes an automatic Assisted Permissions denial to you.
+ - Long sessions no longer keep up to thousands of past session events, including whole model requests, in memory that nothing reads
+ - When an allowed-model policy switches a sub-agent to its fallback model, the sub-agent's started, configured and completed events now name that fallback instead of the blocked model.
+ - `copilot help monitoring` no longer says `NODE_EXTRA_CA_CERTS` is ignored by the OTLP exporter: like other HTTPS requests, it trusts the certificates in `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `CURL_CA_BUNDLE`
+ - Claude Code hooks with an empty matcher now run for every matching event without preventing other repository hooks and settings from loading
+ - Tab completion after `copilot ` in fish works without printing error stack traces
+ - OpenTelemetry spans and metrics name `openai` as the provider for a custom provider configured only by its base URL, such as `COPILOT_PROVIDER_BASE_URL` without `COPILOT_PROVIDER_TYPE`, instead of `github`
+ - OpenTelemetry exports now set a random `service.instance.id` on the resource for every exporter, including file export, so concurrent sessions, even in separate containers, no longer write to the same metric streams.
+ - Session mode checks no longer wait for unrelated pending events.
```

## OpenCode

_TraceRoost reads OpenCode's SQLite database, not its (experimental, undocumented) OTel export. This watches the export so we know when it is worth ingesting._

Read by: `src/logReader.ts`

### packages/util observability (OTLP export)

<https://github.com/anomalyco/opencode>

- 1 commit(s) touched `packages/util/src/observability`, `packages/util/src/observability.ts`:
  - 2026-11-25 [`c85b83e`](https://github.com/anomalyco/opencode/commit/c85b83eb08c3d2666b842848215325acb282d92b) refactor: fix live lint:effect-patterns violations across util, core, and cli (#66418)

## Cursor

_Nothing public to watch: Cursor's OpenTelemetry export is enterprise-only and its CLI is closed source. Add a source here when one appears._

Read by: `src/logReader.ts`

No sources watched.

---

Snapshots and past reports: https://github.com/traceroost/core/tree/otel-watch

