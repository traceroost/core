# OpenTelemetry upstream watch: 2026-12-28

## Claude Code

Read by: `src/spanSummarizer.ts`, `src/claudeTurnJoin.ts`, `src/otlpIngest.ts`, `src/otelTraceKeys.ts`

### Monitoring docs (metrics, events, span attributes)

<https://code.claude.com/docs/en/monitoring-usage.md>

- Changed: 80 line(s)

```diff
- >
- >
- >
- >
- >
- >
- >
- | `bash_command_class` | For the Bash tool: category of the command's first program from a fixed list, such as `vcs` or `package_manager`. `other` for a program outside the list, `unparsed` when the line can't be parsed. Requires Claude Code v2.1.268 or later | |
- | `bash_argv0` | For the Bash tool: the command's first program when it's on the same fixed list, such as `git` or `npm`. `other` for any program outside the list. Requires Claude Code v2.1.268 or later | |
- > [!WARNING]
- If the helper fails or prints output that doesn't meet these requirements, exports fail and your telemetry backend receives nothing from the session until the helper works again. Claude Code reports the failure in:
- * A warning notification in interactive sessions, [`otelHeadersHelper failed; telemetry is not being exported`](https://code.claude.com/docs/en/errors#otelheadershelper-failed), shown once per session when the helper first fails
- * `/status` output
- * The debug log, when running with [`--debug`](https://code.claude.com/docs/en/cli-reference#cli-flags) or after running `/debug` in the session
- * stderr, in non-interactive sessions started with `-p`
- Organizations with multiple teams or departments can add custom attributes to distinguish between different groups using the `OTEL_RESOURCE_ATTRIBUTES` environment variable:
- Claude Code attaches these values as attributes on every metric datapoint and event record, in addition to sending them in the OTLP resource block. When a custom key matches a [standard attribute](#standard-attributes) that Claude Code sets, such as `user.id` or `session.id`, datapoints and events keep the built-in value. A custom value can replace the `client.platform` attribute and the `vcs.*` [repository attributes](#repository-attributes).
- Each custom key becomes a label on every metric series, so high-cardinality values increase storage cost in your metrics backend. To send custom attributes in the resource block only and omit them from datapoint labels, set `OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES=false`. See [Metrics cardinality control](#metrics-cardinality-control).
- > The `OTEL_RESOURCE_ATTRIBUTES` environment variable uses comma-separated key=value pairs with strict formatting requirements:
- > * **No spaces allowed**: values can't contain spaces. For example, `user.organizationName=My Company` is invalid
- > * **Format**: must be comma-separated key=value pairs: `key1=value1,key2=value2`
- > * **Allowed characters**: only US-ASCII characters excluding control characters, whitespace, double quotes, commas, semicolons, and backslashes
- > * **Special characters**: characters outside the allowed range must be percent-encoded, and an `=` inside a value must be written as `%3D`
- > For a value that would need a space, use underscores or camelCase instead. The following examples set `org.name` with each form:
- > ```bash theme={null}
- > ```bash theme={null}
- > export OTEL_RESOURCE_ATTRIBUTES="org.name=Johns_Organization"
- > export OTEL_RESOURCE_ATTRIBUTES="org.name=JohnsOrganization"
- > ```
- > ```
- > You can percent-encode any character, not only the excluded ones. This example encodes both the space and the apostrophe:
- > export OTEL_RESOURCE_ATTRIBUTES="org.name=John%27s%20Organization"
- > Wrapping values in quotes doesn't escape spaces.
- In Claude Tag channel sessions, Claude works as your organization's [shared identity](https://code.claude.com/docs/en/cloud-environments.md#set-the-environment-a-claude-tag-channel-uses) rather than as any member, so don't rely on the `user.*` attributes to identify who tagged Claude.
- * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. In safe mode, this event also fires for plugins that don't load. Requires Claude Code v2.1.169 or later
- * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. Requires Claude Code v2.1.169 or later
- * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. Requires Claude Code v2.1.169 or later
- * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference), `"false"` otherwise. Requires Claude Code v2.1.169 or later
- * `managed_settings.sources`: every managed source that delivers at least one [policy key](https://code.claude.com/docs/en/managed-settings.md#how-claude-code-combines-managed-sources), highest priority first, including sources whose keys don't take effect under `first-wins`. Values are `"remote"`, `"plist"` or `"hklm"` for the MDM or OS-level policy, `"file"` for managed settings files and drop-ins, `"parent"` when an [embedding host](https://code.claude.com/docs/en/managed-settings.md#let-an-embedding-host-add-policy) supplies settings, and `"hkcu"` for the [Windows HKCU registry value](https://code.claude.com/docs/en/managed-settings.md#where-each-mechanism-stores-the-policy) when Claude Code [reads it](https://code.claude.com/docs/en/managed-settings.md#how-claude-code-combines-managed-sources). A source that carries only control keys, or that Claude Code couldn't read, isn't listed. Emitted as an array of strings, empty when no managed source delivers a policy key
- In a session a developer starts, MCP tool calls, Bash commands, and file edits are therefore attributed to that developer. Claude Code doesn't act under a separate service account there; the identity recorded on each event is the developer's own Claude account, or the developer's IdP identity on a [Claude apps gateway](https://code.claude.com/docs/en/claude-apps-gateway) session. In Claude Tag channel sessions, Claude works as your organization's [shared identity](https://code.claude.com/docs/en/cloud-environments.md#set-the-environment-a-claude-tag-channel-uses) instead.
+ ```bash theme={null}
+ ```
+ ```
+ {
+   "env": {
+   }
+ }
+ | `bash_command_class` | For the Bash tool: category from a fixed list, such as `vcs` or `package_manager`, for the command's first program after wrappers such as `sudo`. `other` for a program outside the list, `unparsed` when the line can't be parsed. Requires Claude Code v2.1.268 or later | |
+ | `bash_argv0` | For the Bash tool: the command's first program, such as `git`, after wrappers such as `sudo`. `other` for a program outside the `bash_command_class` list. Requires Claude Code v2.1.268 or later | |
+ If the helper fails or prints output that doesn't meet these requirements, your telemetry backend receives nothing from the session until the helper works again. To find and fix the cause, see the [`otelHeadersHelper failed` warning](https://code.claude.com/docs/en/errors#otelheadershelper-failed).
+ To tell teams or departments apart in your telemetry, add custom attributes with the `OTEL_RESOURCE_ATTRIBUTES` environment variable:
+ By default, Claude Code sends these attributes in the OTLP resource block and on metric datapoints and events. High-cardinality values on datapoints increase storage cost in your metrics backend. To send custom attributes in the resource block only, set [`OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES=false`](#metrics-cardinality-control).
+ When a custom key matches a [standard attribute](#standard-attributes) that Claude Code sets, such as `user.id`, Claude Code keeps the built-in value in datapoints and events. However, you can replace `client.platform` and the [repository attributes](#repository-attributes) with a custom value.
+ #### Format custom attributes
+ Write `OTEL_RESOURCE_ATTRIBUTES` as comma-separated key=value pairs that follow these rules:
+ * **Allowed characters**: only US-ASCII characters excluding control characters, whitespace, double quotes, commas, semicolons, and backslashes
+ * **Special characters**: in a value, percent-encode characters outside the allowed range and write `=` as `%3D`
+ To include a space in a value, write it as `%20`:
+ export OTEL_RESOURCE_ATTRIBUTES="org.name=Example%20Organization"
+ ### Set custom attributes in Desktop local sessions
+ To label telemetry from local [Code tab](https://code.claude.com/docs/en/desktop.md) sessions, set custom attributes, a service name, or both in the `env` block of a Claude Code [MDM policy or managed settings file](https://code.claude.com/docs/en/managed-settings.md#choose-a-delivery-mechanism).
+ For example, to set a department and a service name:
+ ```json managed-settings.json theme={null}
+     "OTEL_RESOURCE_ATTRIBUTES": "department=engineering",
+     "OTEL_SERVICE_NAME": "engineering-claude-code"
+ Local sessions use these two variables from that `env` block when both of these are true:
+ * The policy or file doesn't set the [`policyHelper`](https://code.claude.com/docs/en/settings-reference#policyhelper) key
+ * Developers use Claude Desktop v4.20458.0 or later with a Claude account
+ To see which values apply when you use more than one managed source, read [how they combine](https://code.claude.com/docs/en/managed-settings.md#how-claude-code-combines-managed-sources).
+ If no managed source sets either variable, Claude Code [ignores them](https://code.claude.com/docs/en/settings-reference.md#how-env-values-interact-with-your-shell) in user, project, or local settings files, because Desktop sets both itself in local Code tab sessions.
+ In Claude Tag channel sessions, Claude works as your organization's [shared identity](https://claude.com/docs/claude-tag/concepts/agent-identity), so the `user.*` attributes might not identify who tagged Claude.
+ * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference#cli-flags), `"false"` otherwise. In safe mode, this event also fires for plugins that don't load. Requires Claude Code v2.1.169 or later
+ * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference#cli-flags), `"false"` otherwise. Requires Claude Code v2.1.169 or later
+ * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference#cli-flags), `"false"` otherwise. Requires Claude Code v2.1.169 or later
+ * `safe_mode`: `"true"` when the session was started with [`--safe-mode`](https://code.claude.com/docs/en/cli-reference#cli-flags), `"false"` otherwise. Requires Claude Code v2.1.169 or later
+ * `managed_settings.sources`: every managed source that delivers at least one [policy key](https://code.claude.com/docs/en/managed-settings.md#how-claude-code-combines-managed-sources), highest priority first, including sources whose keys don't take effect under `first-wins`. A source that carries only control keys, or that Claude Code couldn't read, isn't listed. Emitted as an array of strings, empty when no managed source delivers a policy key. The values are:
+   * `"remote"`: server-managed or gateway-delivered settings
+   * `"plist"` or `"hklm"`: the MDM or OS-level policy
+   * `"file"`: managed settings files and drop-ins
+   * `"parent"`: settings an [embedding host](https://code.claude.com/docs/en/managed-settings.md#let-an-embedding-host-add-policy) supplies
… and 25 more
```

### CHANGELOG.md (telemetry lines only)

<https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

- Changed: 2 telemetry-related line(s) (and 167 other changed line(s) not shown)

```diff
+ - Added Shift+Up/Down (Apple Terminal: Ctrl+X then = or -) to set effort (on clouds, newest models only); not on Claude apps gateway or Claude API with telemetry off (anthropics/claude-code#61904)
+ - Changed detailed beta tracing so that `OTEL_LOG_ASSISTANT_RESPONSES=0` also leaves `response.model_output` off request spans; unset it or set it to `1` to keep the attribute
```

## Codex

Read by: `src/otlpParser.ts`, `src/spanSummarizer.ts`, `src/otelTraceKeys.ts`

### codex-rs/otel crate and the otel config

<https://github.com/openai/codex>

- 2 commit(s) touched `codex-rs/otel`, `codex-rs/core/src/config/otel.rs`, `codex-rs/core/src/otel_init.rs`:
  - 2026-12-24 [`6d81c1f`](https://github.com/openai/codex/commit/6d81c1ff938eb52a6984cbe0e7f5de7938a2c6c2) Omit extension metrics when the session has no active exporter (#70565)
  - 2026-12-23 [`853a5d7`](https://github.com/openai/codex/commit/853a5d775879be6b0d2414d7bbded0ee92f01480) Measure rendered payload sizes by WorldState section (#70406)

### codex-rs/otel/README.md (events, attributes, config keys)

<https://raw.githubusercontent.com/openai/codex/main/codex-rs/otel/README.md>

- Changed: 11 line(s)

```diff
- `codex.additional_context_key` records one event per submitted key on each
- and account IDs. It omits values, entry names and emails. Keys stay out of
- metric labels.
+ On `codex_otel.log_only`, `codex.additional_context_key` records one event per submitted key on each
+ and account IDs. It omits values, entry names and emails. Submitted keys stay
+ out of metric labels.
+ On `codex_otel.trace_safe`, the event covers only registered WorldState sections.
+ It records `thread_id`, `turn_id`, the session SKU when available, catalog
+ membership and the rendered payload’s `byte_count`. The
+ `codex.world_state.byte_count` histogram groups nonempty renders by section
+ `key` and `delivery`. A retained section can report zero bytes in the log.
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

- No change.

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

