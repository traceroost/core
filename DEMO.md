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

`--tour` walks: the Traces tab → expands a trace and steps through its Overview / Waterfall (picking its first signal to light up the steps behind it) / Flow detail nav (Tools and Files are skipped on purpose; see `demo/tour.ts`) → Analytics, through every view in its left menu (cost, output, efficiency, agents) → the Alerts panel behind the header bell, where Alerts and Automation live (they aren't top-level tabs) → Advisor's Recommendations (Instruction files and Results are skipped: in a demo the first has no instruction files to show and the second stays empty until a suggestion is applied) → back to Traces and the Export drawer, then leaves the browser open.

Both rails are walked by position, so a section added to `navSections` is visited without touching the tour; `demo/tour.ts`'s `ANALYTICS_RAIL` / `ADVISOR_RAIL` set how long each one holds, its caption in a recording, and which views are left out (`skip`, each with its reason), and charts hold longer than the tables beside them. A section the tour can't click is logged with a `!` rather than passed over: a stop that silently vanishes looks like a clean run otherwise, which is how the detail nav went missing for two weeks.

Requires `pnpm exec playwright install chromium` once. The browser window stays open after replay finishes; close it manually or `Ctrl+C` the terminal.

### Regenerating the demo GIFs (README and Cloud's home page)

`pnpm run demo:gif` records a captioned tour of the dashboard on a fully isolated instance (a scratch server, scratch `HOME`, real agent config never touched) and encodes it as a GIF. It has two cuts:

- **`readme`** (the default): the whole `--tour` walkthrough above, about a minute. Written to `media/demo.gif` (gitignored), uploaded to `https://static.traceroost.com/demo.<hash>.gif`, and pointed at from two places: this repo's `README.md` (the GitHub README, and the VS Code Marketplace and Open VSX listings), rewritten locally for you to commit; and the GitHub org profile (what <https://github.com/traceroost> shows, from `profile/README.md` in the `traceroost/.github` repo), committed there directly through `gh api`, so it's live as soon as the run ends. That needs `gh` logged in with write access to that repo; skip it with `--no-org-profile`. If it fails, the run still succeeds and prints the link to set by hand.
- **`home`**: a short tour for TraceRoost Cloud's home page, about 15 seconds: the Traces table, Claude's "Build an inventory service" trace opened to its signals, its Waterfall with one signal's steps lit up, the Cost chart, and Advisor's recommendations. `--still` frames can be held after it, each with its own caption: Cloud passes three of its own marketing shots (`pnpm gif:home` in the cloud repo, which runs this). Never uploaded: Cloud commits the file.

Both cuts write a caption for each stop in a bar under the dashboard (`demo/overlay.ts`; the README frame is the dashboard's 1000×646 plus that 46 px bar), and draw a pointer that moves to each control and pulses before it's clicked: a recording can't show the real mouse, and without one the views change with nothing on screen to say why. Captions and hold times live beside the stops in `demo/tour.ts` (`TOUR_TABS`, the rails, `tourSessionDetail`, `HOME_STOPS`).

Everything on static.traceroost.com is immutable: names carry a content hash, the bucket refuses to overwrite an existing file, and responses are cached for a year. A new recording is always a new URL, and old URLs keep serving the GIF they always did. The bucket is provisioned by the `traceroost/static` repo; the upload reads its name from that repo's Pulumi stack outputs, so it needs `aws` and `pulumi` on `PATH` and logged in, and `gh` for the org profile. All three are checked before recording, so a missing login fails in seconds, not after the tour.

```bash
pnpm run demo:gif                       # record, upload, and point README.md at the new URL
pnpm run demo:gif -- --no-upload        # write media/demo.gif only; README.md and the org profile untouched
pnpm run demo:gif -- --no-org-profile   # upload and update README.md, but leave the org profile alone
pnpm run demo:gif -- --cut home --out /tmp/home.gif                 # the home page cut (never uploaded)
pnpm run demo:gif -- --cut home --still "shot.png|Caption|3000" --still-label "TraceRoost Cloud"
pnpm run demo:gif -- --max-mb 4         # size budget (default 4.9 MB; GitHub's README image limit is 5)
pnpm run demo:gif -- --force            # overwrite the output if it already exists
pnpm run demo:gif -- --out /tmp/x.gif   # write elsewhere instead, for review first
pnpm run demo:gif -- --dry-run          # run the tour, skip recording; for tuning pause lengths
pnpm run demo:gif -- --speed 2          # faster tour -> shorter capture
pnpm run demo:gif -- --spread-days 0    # date every trace today (default: 9, see below)
pnpm run demo:gif -- --replay-speed 1   # run the readme cut's replay at the tour's speed (default: 2x)
pnpm run demo:gif -- --headed           # show the browser while it records (debugging)
pnpm run demo:gif -- --theme light      # capture in light mode (default: dark)
pnpm run demo:gif -- --edition full     # record the full edition (default: core, what releases ship)
pnpm run demo:gif -- --no-outcomes      # skip the scratch git repo (no Outcome column/chart data)
pnpm run demo:gif -- --scale 1          # capture at 1x (default 2x, scaled down: sharper text)
```

**How it's recorded.** Frames come from Chromium's own screencast as lossless PNGs at 2x (`demo/screencast.ts`), each with the time it was painted, and are scaled down to the GIF's width. A frame arrives only when the page repaints, so a view held for three seconds is one frame held for three seconds. The encoder builds one 256-colour palette from the pixels that change, maps every frame to it without dithering (a dashboard is flat colour and text, and dithering would sprinkle noise over every panel), re-encodes only the rectangle that changed, and runs gifsicle's lossy pass over the result. Near-duplicate frames are dropped and the frames that remain held longer, so the timing doesn't change. If the result is over budget, it retries with a looser duplicate threshold, and it fails without uploading if the last step is still too large. The README cut comes out around 1 MB and the home cut around 0.5 MB.

**When recording starts.** The `home` cut lets the whole story land and the outcomes resolve first, so its first frame is a full table. The `readme` cut starts as soon as the trace it opens (the story's third chapter) has landed, so later chapters still arrive while it records.

**Why the recording dates the story in the past, and runs the replay ahead of the tour.** Two defaults exist only for the GIF; `demo:show` has neither, because watching sessions arrive is the point there.

`--spread-days 9` dates the story's ten chapters across the last ten days (`replay.ts --spread-days`). Analytics' two over-time charts bin by UTC day, so with every session landing in one hour they drew a single bar each. The chart was accurate and useless. The last chapter is still ~now, so the newest session still arrives live while the tour watches.

`--replay-speed 2` runs the `readme` cut's replay at twice the tour's speed, so the story has essentially landed by the time the tour reaches Analytics and Advisor, while the Traces stop earlier in the tour still catches sessions arriving.

By default the replay also seeds a scratch git repo at `<scratch>/petstore/pethaven` (`demo/replay.ts --demo-repo`), so the Repo column reads `petstore/pethaven`, with some story files merged into `main`, some only committed on a feature branch and some left uncommitted, and backdates the sessions past the dashboard's 2-minute active-session grace window, so the Traces table's Out column and Analytics' Outcome & Token Spend chart show real merged / committed / uncommitted verdicts for the Claude and Codex sessions. (Copilot's OTEL spans carry no workspace, so its rows stay unclassified.)

Requires `pnpm exec playwright install chromium` (once) and `ffmpeg` on `PATH` (`brew install ffmpeg` / `apt install ffmpeg`). `TRACEROOST_CHROMIUM=<path>` uses another Chromium build instead of Playwright's own. Record on macOS when you can: on Linux the dashboard's `-apple-system` / `system-ui` font stack falls back to DejaVu Sans, so where Inter is installed the script points the browser at it instead (a scratch fontconfig file, this browser only). See `demo/capture-gif.ts`'s header comment for why it's built this way (two independent layers keep it from ever touching the real machine's agent config, not just one).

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
