# OpenTelemetry upstream watch: 2026-12-15

## Claude Code

Read by: `src/spanSummarizer.ts`, `src/claudeTurnJoin.ts`, `src/otlpIngest.ts`, `src/otelTraceKeys.ts`

### Monitoring docs (metrics, events, span attributes)

<https://code.claude.com/docs/en/monitoring-usage.md>

- Changed: 34 line(s)

```diff
- | Environment Variable | Description | Default Value | Example to Disable |
- | `ttft_ms` | Time to first token in milliseconds | |
- These custom attributes are included in all metrics and events, allowing you to:
- * Filter metrics by team or department
- * Track costs per cost center
- * Create team-specific dashboards
- * Set up alerts for specific teams
- Claude Code attaches these values as attributes on every metric datapoint and event record, in addition to sending them in the OTLP resource block. Because most metrics backends expose datapoint attributes as queryable labels, you can group and filter metrics by your custom keys directly. Except for the `vcs.*` [repository attributes](#repository-attributes), custom keys never override the [standard attributes](#standard-attributes) such as `user.id` or `session.id`: when a key collides, Claude Code keeps the built-in value.
- Set `OTEL_METRICS_INCLUDE_REPOSITORY=true` to tag metrics and events with the identity of the session's repository, so a shared collector can attribute usage per repository. Requires Claude Code v2.1.269 or later.
- Claude Code derives these attributes once per session from the repository's `origin` remote. When the HTTPS and SSH remotes of a repository name the same host and the same path, as they do on GitHub, GitLab, and Bitbucket Cloud, both produce identical values:
- * The [sandbox's network proxy](https://code.claude.com/docs/en/sandboxing.md#network-isolation) refuses a connection or request
- | `"sandbox_override"` | The prompt to [run a command outside the sandbox](https://code.claude.com/docs/en/sandboxing.md#the-unsandboxed-retry-escape-hatch) | `reason_code` |
- | `"sandbox_network"` | The call ran and the [sandbox's network proxy](https://code.claude.com/docs/en/sandboxing.md#network-isolation) refused a connection or request | `sandbox_violation_count` |
- * `enabled_via`: how the plugin was enabled: `"default-enable"`, `"org-policy"`, `"admin-install"`, `"seed-mount"`, or `"user-install"`. The `"admin-install"` value means the plugin is set to required or auto-install in [**Organization settings > Plugins & skills**](https://claude.ai/admin-settings/skills?tab=inventory), or on the **Plugins** or **Marketplaces** page in the newer layout. Before v2.1.246, Claude Code reported these plugins as `"user-install"` or `"seed-mount"`
+ ---
+ ---
+ agent:
+   instructions: Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.
+   endpoint: https://code.claude.com/docs/.well-known/search?q={query}
+   method: GET
+   documentation: https://developers.cloudflare.com/ai-search/how-to/search-for-agents/
+ | Environment Variable | Description | Default Value | Value to Override Default |
+ | `ttft_ms` | Time from request start until the first event of the API's response stream arrives, in milliseconds. That stream event comes before the first token | |
+ Claude Code attaches these values as attributes on every metric datapoint and event record, in addition to sending them in the OTLP resource block. When a custom key matches a [standard attribute](#standard-attributes) that Claude Code sets, such as `user.id` or `session.id`, datapoints and events keep the built-in value. A custom value can replace the `client.platform` attribute and the `vcs.*` [repository attributes](#repository-attributes).
+ | `client.platform` | Where a session in a [self-hosted environment](https://code.claude.com/docs/en/self-hosted-environments) was started from, such as `web_claude_ai`, `scheduled_trigger`, or `unknown`. Requires Claude Code v2.1.345 or later | Included on self-hosted sessions |
+ Set `OTEL_METRICS_INCLUDE_REPOSITORY=true` to tag metrics and events with the identity of the session's repository, so a shared collector can attribute usage per repository. Requires Claude Code v2.1.269 or later. Claude Code derives these attributes once per session from the repository's `origin` remote.
+ When the HTTPS and SSH remotes of a repository name the same host and the same path, as they do on GitHub and GitLab, both produce identical values:
+ A Bitbucket Cloud remote on `ssh.bitbucket.org` produces the same values as one on `bitbucket.org`, though the hosts differ. Before v2.1.335, that remote's `vcs.repository.url.full` used the host `ssh.bitbucket.org`, and `vcs.provider.name` was omitted.
+ * `ttft_ms`: Milliseconds from the start of the request until the first event of the API's response stream arrives. The name stands for time to first token, but that stream event comes before the first token. Requires Claude Code v2.1.268 or later
+     * An Agent SDK [`canUseTool`](https://code.claude.com/docs/en/agent-sdk/typescript#canusetool) callback or [`--permission-prompt-tool`](https://code.claude.com/docs/en/cli-reference#cli-flags) tool that answers with [`decisionClassification: "config"`](https://code.claude.com/docs/en/agent-sdk/typescript#permissionresult). Requires Claude Code v2.1.336 or later
+ * The [sandbox's network proxy](https://code.claude.com/docs/en/sandbox-reference.md#sandbox-network-proxy) refuses a connection or request
+ | `"sandbox_override"` | The prompt to [run a command outside the sandbox](https://code.claude.com/docs/en/sandbox-setup.md#the-unsandboxed-retry-escape-hatch) | `reason_code` |
+ | `"sandbox_network"` | The call ran and the [sandbox's network proxy](https://code.claude.com/docs/en/sandbox-reference.md#sandbox-network-proxy) refused a connection or request | `sandbox_violation_count` |
+ * `enabled_via`: how the plugin was enabled: `"default-enable"`, `"org-policy"`, `"admin-install"`, `"seed-mount"`, or `"user-install"`. The `"admin-install"` value means the plugin is set to required or auto-install in [**Organization settings**](https://claude.ai/admin-settings/skills?tab=inventory). Before v2.1.246, Claude Code reported these plugins as `"user-install"` or `"seed-mount"`
```

### CHANGELOG.md (telemetry lines only)

<https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

- Changed: 20 telemetry-related line(s) (and 573 other changed line(s) not shown)

```diff
+ - Added retries to OpenTelemetry exports over HTTP when the collector can't be reached, and support for IPv6 addresses and `user:password@` in endpoints
+ - Improved reading on Bedrock, Vertex and Foundry, and with telemetry off: Claude opens short PDFs that you @-mention, reads the first 10 pages of long ones, and finds up to 500 files at once
+ - Improved compaction on Bedrock, Vertex and Foundry, and with telemetry off: Claude is told which skills were cut short, so that it can load them again
+ - Changed OpenTelemetry `claude_code.llm_request` spans: `gen_ai.request.model` drops the `[1m]` tag, and `gen_ai.response.id` is now the message ID, absent on failed requests
+ - Self-hosted runner: Added a log warning and two `/metrics` gauges for low memory on Linux, and `connected` and `last_error` in `GET /healthz`, which show why a runner isn't polling
+ - [VSCode] Fixed sessions that are working, run a background task or use Remote Control still sending usage events after you turn off VS Code's telemetry setting
+ - Added `OTEL_LOG_SYSTEM_PROMPTS`, which puts custom and appended system prompts on OpenTelemetry trace spans in terminal and SDK sessions; off by default
+ - Added `error.type`, request settings and tool names to OpenTelemetry spans. Failed turns now have the status error, so check dashboards and alerts that count it
+ - Windows: Improved how soon PowerShell commands start on Bedrock, Vertex and Foundry, and with telemetry off; `CLAUDE_CODE_DISABLE_SHELL_HEAD_START=1` turns this off
+ - Changed `OTEL_LOG_TOOL_DETAILS` to also put the names of the tools offered to the model on OpenTelemetry trace spans
+ - Self-hosted runner: Added a daily log warning, from 30 days before the environment secret expires, and a metric with its expiry time
+ - Self-hosted runner: Added `claude_code_self_hosted_runner_session_queue_wait_seconds`, how long sessions waited for a runner, to each runner's `/metrics`
+ - Added to OpenTelemetry: `canonical_model`, which names a model the same way on every provider, each request's cost and context window size, and an event for plugins that don't load
+ - Fixed OpenTelemetry's active time counting the time that a computer slept during a reply (anthropics/claude-code#109242)
+ - Self-hosted runner: Added log lines and metrics on how long each step of a session's start takes, and on tool calls that a failing `PreToolUse` hook didn't check
+ - Fixed plugins and skills from your claude.ai account not syncing when `DISABLE_TELEMETRY` or `DO_NOT_TRACK` is set, or when your editor's telemetry is off in VS Code
+ - Changed for Claude Desktop admins: hiding saved logins is paused in Desktop, except with telemetry off, or on third-party providers where Claude Code's own settings turn on the sandbox
+ - Self-hosted runner: Added `--health-host 127.0.0.1`, a `/readyz` page on the orchestrator, and metrics for refused model requests and for how sessions are released
+ - Gateway: Added sign-ins, and each request's IP address and user agent, to the audit events
+ - Fixed long waits with nothing on screen after an API error when telemetry is turned off
```

## Codex

Read by: `src/otlpParser.ts`, `src/spanSummarizer.ts`, `src/otelTraceKeys.ts`

### codex-rs/otel crate and the otel config

<https://github.com/openai/codex>

- 3 commit(s) touched `codex-rs/otel`, `codex-rs/core/src/config/otel.rs`, `codex-rs/core/src/otel_init.rs`:
  - 2026-12-14 [`6215eeb`](https://github.com/openai/codex/commit/6215eebed4ff229eccb588a8034396c85ba88716) Warn once per client when Statsig metrics exports fail TLS on macOS (#67913)
  - 2026-12-14 [`9c874f1`](https://github.com/openai/codex/commit/9c874f1b41b1c6b700acc9168c99f8b18f6a08e2) Offer TLS 1.3 for Statsig metrics under managed network policies on macOS (#67898)
  - 2026-12-09 [`ffa343f`](https://github.com/openai/codex/commit/ffa343fa9f84cc893b53dfc25f0b825c507edaa5) Export OpenTelemetry signals through the managed gateway (#66513)

### codex-rs/otel/README.md (events, attributes, config keys)

<https://raw.githubusercontent.com/openai/codex/main/codex-rs/otel/README.md>

- Changed: 32 line(s)

```diff
+ ## Send telemetry to a managed gateway
+ With a managed `[gateway]` enrollment and OAuth header delivery,
+ select the gateway independently for each signal in the OTEL configuration.
+ ```toml
+ ```toml
+ [otel]
+ exporter = "gateway"
+ metrics_exporter = "gateway"
+ trace_exporter = "gateway"
+ ```
+ ```
+ Codex sends binary OTLP/HTTP to `/v1/logs`, `/v1/metrics` and `/v1/traces`
+ under the enrolled Gateway URL. It uses the saved Gateway OAuth session
+ even when another provider handles inference. The default is `Authorization: Bearer`.
+ If your Gateway uses a custom header, set the same header in managed
+ `requirements.toml` for inference and telemetry.
+ [gateway.auth.delivery]
+ kind = "header"
+ name = "X-Gateway-Authorization"
+ Codex sends only the Gateway credential on telemetry requests. Bundle fetches
+ continue to use `Authorization: Bearer`. The exporter requires header delivery.
+ While managed OAuth discovery is pending, the signal stays
+ off until the resolved configuration loads. Sign in to the gateway normally.
+ Background exports never open a browser and require a usable login. A 401
+ permits one refresh and replay of the original batch. Redirects are disabled.
+ Use a conventional `otlp-http` exporter for a separate collector. It never
+ receives the gateway login. A headers helper and gateway OAuth cannot supply
+ credentials to the same exporter. Existing prompt and response logging
+ preferences still apply.
+         auth: None,
+         auth: None,
+         auth: None,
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

- Changed: 3 telemetry-related line(s) (and 269 other changed line(s) not shown)

```diff
+ - Enable authorized telemetry by default for GitHub App installation tokens. To opt out, use --disable-client-telemetry instead of COPILOT_INSTALLATION_TELEMETRY=false.
+ - Enable authorized telemetry by default for GitHub App installation tokens. To opt out, use --disable-client-telemetry instead of COPILOT_INSTALLATION_TELEMETRY=false.
+ - Show the correct ages for earlier turns in `/rewind` when resuming a session whose event log rotated.
```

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

