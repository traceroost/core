# Demo toolchain

Scripts for generating realistic TraceRoost trace data without a real AI agent, a real API key, or any real/sensitive data, useful for local development, screenshots, and live demos. Every scenario plays out against a single running example (a pet store app: adoption flow, inventory, checkout, pet-image uploads) so the demo tells one coherent story across scenarios and agents instead of unrelated snippets.

All commands assume the standalone server is running:

```bash
pnpm run local
```

This starts the OTLP collector on port `4318` and the dashboard UI on port `4315`.

## Replay (synthetic data)

```bash
pnpm run demo                                    # all agents, all scenarios
pnpm run demo -- --agents codex                  # Codex only
pnpm run demo -- --scenario loop --agents claude,codex
pnpm run demo -- --speed 5                       # 5x faster than real-time
pnpm run demo -- --scenario story                # 10-trace petstore build-out (see below)
```

`demo/replay.ts` sends synthetic OTLP spans directly to the collector's `/v1/traces` endpoint: no real agent runs, no API cost is incurred.

**Flags:**

| Flag | Values | Default | Notes |
| --- | --- | --- | --- |
| `--scenario` | `normal`, `loop`, `errors`, `compaction`, `all`, `story` | `all` | `compaction` is Claude-only |
| `--agents` | comma-separated: `claude`, `codex`, `copilot` | all three | invalid names are ignored; an empty/invalid list falls back to all three |
| `--speed` | multiplier | `1` | e.g. `--speed 5` runs 5x faster |
| `--spread-days` | days | `0` | `story` only: dates the 10 chapters across the last n days, oldest chapter first, instead of all of them landing in the hour the replay runs. Analytics' over-time charts bin by UTC day, so without it they draw a single bar. Keep it under 56 or the bars turn weekly. |
| `--port` | port number | `4318` | must match the collector's OTLP port |
| `--token` | bearer token | `$TRACEROOST_TOKEN` | only for a server bound beyond loopback (the Docker image), whose OTLP port requires it: `/data/.traceroost/config.json`'s `authToken` |

**Scenarios** (each runs once per requested agent, except `compaction`):

- `normal`: clean multi-turn task. Populates a trace's Overview, Waterfall, Flow, Tools and Files sub-tabs, plus Analytics.
- `loop`: the same failing command repeated several times. Triggers the Loop Breaker automation and the "Tool Call Deadlock" / "Repeated Error" signals.
- `errors`: a type error followed by a fix. Populates the error counts and Insights in a trace's Overview sub-tab.
- `compaction`: input tokens grow ~4x per turn (Claude only). Triggers the Context Compaction automation.
- `all`: every scenario above, in sequence.
- `story`: a fixed 10-chapter narrative building out the same petstore app from scratch: scaffold → data model → inventory service → checkout discount → image upload → search + caching → e2e tests → a Docker build stuck in a loop → a type error and its fix → a TODO sweep that triggers context compaction. Every chapter has a claude/codex/copilot variant and touches a distinct, realistic set of files (not just `cart.ts`/`discounts.ts`), so the Files tab reads like one real app taking shape. Runs **10 traces per requested agent**. Unfiltered (default, all three agents) that's 30 traces; `--agents codex` narrows it to the 10 Codex-told chapters, not fewer.

### Browser demo

```bash
pnpm run demo:show -- --scenario story                 # the full 30-trace petstore build-out (10 per agent)
pnpm run demo:show -- --scenario story --agents codex   # ...just Codex's 10 chapters
pnpm run demo:show                                      # open a headed Chromium window + replay all scenarios
pnpm run demo:tour                                      # also navigate between dashboard tabs automatically
pnpm run demo:show -- --speed 4                         # flags pass through to replay
pnpm run demo:show -- --cdp                             # reuse an already-open demo browser (see below)
```

Note: for the plain (non-`story`) scenario matrix, `--agents` still *filters* rather than adds: `--agents codex` alone runs the default `all` matrix restricted to Codex, which is only 3 traces (`normal`/`loop`/`errors`; `compaction` stays Claude-only outside of `story` mode). Only `--scenario story` guarantees 10 traces per requested agent.

**`--cdp`**: by default every `demo:show`/`demo:tour` run opens a brand new Chromium window. `--cdp` attaches to a browser this script already left open instead, over the Chrome DevTools Protocol, so repeated runs reuse the same window/tab rather than piling up new ones. There's no port to hunt for: it always uses the same fixed port (`9223`, override with `--cdp-port`), so the first `--cdp` run finds nothing there yet and just launches a fresh window with that debug port open; every run after that attaches to it. Ctrl+C in `--cdp` mode leaves the browser running for next time instead of closing it. This can only attach to a browser started this way; it can't reach into an arbitrary Chrome window you already had open without a debug port exposed.

`--tour` walks: the Traces tab → expands the most recent trace and steps through its Overview / Waterfall / Flow / Files detail nav (Tools is skipped on purpose; see `demo/tour.ts`) → Analytics, through every view in its left menu (cost, output, efficiency, agents) → the Alerts panel behind the header bell, where Alerts and Automation live (they aren't top-level tabs) → Advisor, through its views too (recommendations, instruction files, results) → back to Traces and the Export drawer, then leaves the browser open.

Both rails are walked by position, so a section added to `navSections` is visited without touching the tour; `demo/tour.ts`'s `ANALYTICS_RAIL` / `ADVISOR_RAIL` only set how long each one holds, and charts hold about twice as long as the tables beside them. A section the tour can't click is logged with a `!` rather than passed over: a stop that silently vanishes looks like a clean run otherwise, which is how the detail nav went missing for two weeks.

Requires `pnpm exec playwright install chromium` once. The browser window stays open after replay finishes; close it manually or `Ctrl+C` the terminal.

### Regenerating the README demo GIF

`pnpm run demo:gif` runs the same `--tour` walkthrough above, headless, on a fully isolated instance (a scratch server, scratch `HOME`, real agent config never touched), records it to `media/demo.gif` (gitignored), uploads it to `https://static.traceroost.com/demo.<hash>.gif`, and points two image links at that URL:

- **This repo's `README.md`** (the GitHub README, and the VS Code Marketplace and Open VSX listings): rewritten locally. Commit the README change to publish it.
- **The GitHub org profile** (what <https://github.com/traceroost> shows, from `profile/README.md` in the `traceroost/.github` repo): committed there directly through `gh api`, so it's live as soon as the run ends. Needs `gh` logged in with write access to that repo; skip it with `--no-org-profile`. If it fails, the run still succeeds and prints the link to set by hand.

Everything on static.traceroost.com is immutable: names carry a content hash, the bucket refuses to overwrite an existing file, and responses are cached for a year. A new recording is always a new URL, and old URLs keep serving the GIF they always did. The bucket is provisioned by the `traceroost/static` repo; the upload reads its name from that repo's Pulumi stack outputs, so it needs `aws` and `pulumi` on `PATH` and logged in, and `gh` for the org profile. All three are checked before recording, so a missing login fails in seconds, not after the tour.

```bash
pnpm run demo:gif                       # record, upload, and point README.md at the new URL
pnpm run demo:gif -- --no-upload        # write media/demo.gif only; README.md and the org profile untouched
pnpm run demo:gif -- --no-org-profile   # upload and update README.md, but leave the org profile alone
pnpm run demo:gif -- --max-mb 4         # size budget (default 4.9 MB; GitHub's README image limit is 5)
pnpm run demo:gif -- --force            # overwrite media/demo.gif if it already exists
pnpm run demo:gif -- --out /tmp/x.gif   # write elsewhere instead, for review first
pnpm run demo:gif -- --dry-run          # run the tour, skip recording — for tuning pause lengths
pnpm run demo:gif -- --speed 2          # faster tour -> shorter capture
pnpm run demo:gif -- --spread-days 0    # date every trace today (default: 9, see below)
pnpm run demo:gif -- --replay-speed 1   # run the replay at the tour's speed (default: 2x)
pnpm run demo:gif -- --headed           # show the browser while it records (debugging)
pnpm run demo:gif -- --theme light      # capture in light mode (default: dark)
pnpm run demo:gif -- --edition full     # record the full edition (default: core, what releases ship)
pnpm run demo:gif -- --no-outcomes      # skip the scratch git repo (no Outcome column/chart data)
```

To stay within the size budget, the encoder drops near-duplicate frames (the tour spends most of its time paused on a view). The remaining frames are held longer, so the timing doesn't change. If the result is over budget, it retries with a looser duplicate threshold, and it fails without uploading if the last step is still too large.

**Why the recording dates the story in the past, and runs the replay ahead of the tour.** Two defaults exist only for the GIF; `demo:show` has neither, because watching sessions arrive is the point there.

`--spread-days 9` dates the story's ten chapters across the last ten days (`replay.ts --spread-days`). Analytics' two over-time charts bin by UTC day, so with every session landing in one hour they drew a single bar each. The chart was accurate and useless. The last chapter is still ~now, so the newest session still arrives live at the top of the table while the tour watches.

`--replay-speed 2` runs the replay at twice the tour's speed. They used to share `--speed`, which meant the story was less than half sent when the tour reached Analytics, so it recorded half-drawn charts and an Advisor still saying it hadn't seen enough traces to suggest anything. At 2x the story has essentially landed by then, and the Traces stop earlier in the tour still catches sessions arriving.

By default the replay also seeds a scratch git repo (`demo/replay.ts --demo-repo`), with some story files merged into `main`, some only committed on a feature branch and some left uncommitted, and backdates the sessions past the dashboard's 2-minute active-session grace window, so the Traces table's Out column and Analytics' Outcome & Token Spend chart show real merged / committed / uncommitted verdicts for the Claude and Codex sessions. (Copilot's OTEL spans carry no workspace, so its rows stay unclassified.)

Requires `pnpm exec playwright install chromium` (once) and `ffmpeg` on `PATH` (`brew install ffmpeg` / `apt install ffmpeg`); the conversion from the recorded video to an optimized, palette-based GIF shells out to it in two passes. See `demo/capture-gif.ts`'s header comment for why it's built this way (two independent layers keep it from ever touching the real machine's agent config, not just one).

### Stills for TraceRoost Cloud's home page

`pnpm run demo:stills` takes the home page's two pictures of this tool: one trace's **Overview** (its numbers, signals and first insight card) and its **Waterfall**, each in light and dark, at 2x and 1200 CSS px wide, into `media/stills/` (gitignored). It runs on the same isolated scratch instance as the GIF (`demo/scratch-instance.ts`: scratch `HOME`, `TRACEROOST_NO_AUTOCONFIG=1`), replays the `story` to completion against a scratch git repo, then expands one trace and screenshots it. Nothing is uploaded; Cloud imports the files with `pnpm screenshot:marketing --core-stills <this repo>/media/stills`.

```bash
pnpm run demo:stills                              # default trace: Claude's "Build an inventory service"
pnpm run demo:stills -- --list                    # print the 30 story traces in table order, take nothing
pnpm run demo:stills -- --trace "codex.*search"   # the first row whose text matches (case-insensitive regex)
pnpm run demo:stills -- --out-dir /tmp/stills     # write elsewhere
```

The demo repo is seeded at `<scratch>/petstore/pethaven`, so the Repo column reads `petstore/pethaven` rather than the scratch directory's random name.

## Capturing real agent runs as fixtures

For a deterministic replay of an actual agent run (rather than synthetic data), record one with `pnpm run capture`, then replay it later:

```bash
pnpm run capture -- my-session              # start recording
pnpm run capture -- --duration 120          # auto-save after 120s
pnpm run capture:list                       # list saved fixtures
pnpm run capture -- --delete my-session     # remove a fixture

pnpm run demo -- --fixture my-session       # replay a saved fixture
```

Works with Claude Code and Codex, both of which route telemetry through the standalone server's OTLP endpoint. Copilot telemetry routes through the VS Code extension instead, so it can't be captured this way. Record a mixed Claude Code / Codex run if you need fixture coverage.

**Before committing any fixture file**, run the redaction script (fixture JSON is gitignored by default specifically to prevent accidental PII exposure):

```bash
node scripts/redact-spans.js
```

## Replaying a trace export file

```bash
pnpm run demo -- --file /path/to/export_redacted_claude_main_20260522_152343.json
```

Accepts three kinds of JSON file: a trace summary export from the dashboard's **Export…** (full or redacted), a raw span file from the `TraceRoost: Export Live OTel Spans (debug)` command (like the example above), or a capture fixture. CSV and Markdown exports aren't supported as replay input. Without `--speed`, a file is sent all at once rather than paced.

> A trace summary export can't reconstruct the original per-turn timeline (it carries the trace's aggregate fields, not raw OTEL spans), so each trace is replayed as approximate synthetic spans. Use a raw span export or a capture fixture when the timeline matters.

## Generating and validating fixtures for tests

Separate from the demo/capture flow above: these back the automated test suite, not live demos:

```bash
pnpm run fixtures:generate    # (re)generate demo/fixtures/*.json from generate-fixtures.js
pnpm run fixtures:validate    # validate fixtures against the current summarizer logic
pnpm run fixtures:check       # generate + validate against a scratch dir, leaving repo fixtures untouched
```
