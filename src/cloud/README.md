# `src/cloud/`: why this is a separate directory (and a separate license)

If you're browsing the tree wondering why this exists outside the rest of
`src/`, this is the short answer. For the deep architecture, see
[ARCHITECTURE.md §15](../../ARCHITECTURE.md#15-traceroost-cloud-org-link)
(module map, editions, surfaces, the free/paid boundary) and
[CLOUD_ARCHITECTURE.md](../../CLOUD_ARCHITECTURE.md) (the wire contract and
every endpoint a linked machine calls).

## What's in here

```
src/cloud/
├── org/           the Cloud (networked) half: OAuth link, credentials, the
│                  panel/CLI controller that turns a session close into a
│                  queued rollup
└── forward/       the wire format, the disk-backed queue, and the sender
                   that drains it to the hosted service, only while linked
```

Two mirrored directories carry the webview and CLI surfaces for the same
code: `media/src/cloud/panels/` (the Org panel) and `standalone/cloud/`
(`org`, `--explain-payload`, `cluster`, and the telemetry step of
`advise --apply`).

## What lives here

Everything under `src/cloud/`, `media/src/cloud/` and `standalone/cloud/` is
TraceRoost Cloud's linking and uploading, and nothing else. The free, local
features sit outside it:

| Location | What it is |
| --- | --- |
| `src/attribution/` | who wrote which surviving lines, from git history and session records, no network |
| `src/turnover/` | the cohort and survival engine behind `traceroost cohort` (alias `churn`), built on `attribution/`'s output |
| `src/repoKey.ts` | the repo hash every install shows in the Traces table's Repo (ID) column, from the repo's root commit, no network |
| `standalone/local/` | the local CLI analysis commands: `find`, `trace`, `patterns`, `cohort`, `advise` |

Where a local command has one optional cloud step (resolving a cloud
`repo_hash` back to a local clone for `find`/`patterns`/`cohort`, or queueing
an instruction-telemetry event after `advise --apply`), the local module takes
that step as a parameter (`standalone/local/repoResolve.ts`'s
`RepoHashResolver`, `adviseCli.ts`'s `AfterApplyHook`) and `standalone/cli.ts`
passes the cloud implementation in. Local code never imports from a `cloud/`
directory.

Everything else reaches these directories only through three seams:
`src/cloudBridge.ts` (implemented here by `bridge.ts`), `media/src/orgPanel.ts`
and `standalone/cliCloud.ts` (implemented by `standalone/cloud/cliBridge.ts`),
each with an inert core stub beside it.

That makes the directory boundary mean one thing: **leave every `cloud/`
directory out and the free product still builds and works**, which is exactly
what the core edition does (`node esbuild.js --edition=core`; see
CONTRIBUTING.md → Editions). The directory is the
unit the core build leaves out, and the unit covered by the different license
below. The free/paid rule is in CLOUD_ARCHITECTURE.md (its two rules): nothing
local is gated behind Cloud, and `attribution/` and `turnover/` are free (MIT).

## The license split

This is the one directory in the repository **not** covered by the root
[MIT LICENSE](../../LICENSE). See [NOTICE.md](../../NOTICE.md) for the exact
scope and [LICENSE](LICENSE) here for the terms (Business Source License
1.1).

Why: everything else in this repository (the dashboard, the log readers,
the standalone server, the extension shell) is a local developer tool with no
plan to be sold as a hosted service. `src/cloud/` is the client half of the one
commercial hosted product here, the org/cloud service. Under MIT, anyone could
take this source, stand up the hosted half and compete with that product on day
one; the free local features can't be undercut that way, because there is no
hosted component to duplicate. BSL fits that risk: the source stays visible and
usable for your own work (self-host it, build on it, run it as part of
TraceRoost itself), re-hosting it commercially without an agreement is fenced
off, and it converts to Apache 2.0 on the Change Date (2030-09-11), so the fence
isn't permanent.

Practically, this has near-zero effect on anyone using TraceRoost normally:
the npm package and VSIX only ship a compiled bundle (`src/**` is excluded
from both by `package.json`'s `files` list and `.vscodeignore`), so the license split is a
statement about *this GitHub repository's source*, not about a restriction
end users of the product ever run into.
