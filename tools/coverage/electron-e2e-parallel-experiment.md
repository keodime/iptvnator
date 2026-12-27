# Electron E2E concurrency experiment (not enabled)

The ordinary CI still runs four Linux Electron E2E runner jobs with one
Playwright worker per job. Do not increase `workers` or enable this experiment
without qualification. This note describes a possible reduction in the longest
remaining active-compute path without purchasing a larger runner, adding runner
jobs, changing test filters, or adding an Actions cache.

## Measured bottleneck

The following successful PR runs on 2026-12-27 supplied 28 Electron Linux job
logs: 52135123262, 52135070001, 52132328595, 52127132987, 52123201522,
52119479220, 52116141154. The Playwright test lines match all 200 currently
discovered spec files. Summing the reported individual test durations (including
recorded retry attempts) gives these medians for today's four weighted shards:

| Existing shard | Median summed test durations (s) |
| --- | ---: |
| 1 | 870 |
| 2 | 874 |
| 3 | 931 |
| 4 | 857 |

The slowest complete Electron job in each run took about 16–17 minutes on an
already available runner. The Linux build asset job takes 89–123 seconds once
scheduled; pnpm install takes about 6–14 seconds, and the Electron binary is
already installed/downloaded in about 0–3 seconds. A shared Electron E2E build
artifact already exists. Optimizing dependency downloads or rebalancing four
already balanced shards cannot remove many minutes. Separate queue delays vary
from almost zero to 15 minutes after the build in these runs (older congested
runs were much worse). No change here can promise queue latency.

Expensive files by median summed test durations: theme presets 112s, favorites
107s, recent 105s, sources 98s, Xtream retained history 85s, live-format 83s,
playlist switching 83s, playback headers 81s and late connection 81s. These are
actual app interactions, restart checks, imported catalogs, and playback recovery;
removing or shortening semantic checks just to reduce runtime is not acceptable.
The largest two auto-live-format tests take about 39 seconds each and genuinely
exercise a failed HLS segment followed by TS recovery.

## Candidate shape, not a workflow change

Retain four existing Linux runner jobs but launch two independent serial
Playwright process trees within each job. Each process receives one shard from
an eight-shard partition. Fit contiguous whole-file boundaries using the median
reported file duration; `PWTEST_SHARD_WEIGHTS=53:106:74:61:77:70:45:43` is a
starting point, not a promise that Linux has identical static skip counts.
The pinned Playwright 1.66.0 `--list --reporter=json` discovery on Windows gives:

| Candidate shard | Discovered tests | Files | Modeled serial seconds |
| --- | ---: | ---: | ---: |
| 1 | 55 | 17 | 431 |
| 2 | 108 | 47 | 452 |
| 3 | 90 | 31 | 449 |
| 4 | 62 | 19 | 455 |
| 5 | 97 | 21 | 443 |
| 6 | 72 | 29 | 419 |
| 7 | 45 | 14 | 445 |
| 8 | 44 | 22 | 452 |

Exact discovered ID multiset equals the original unsharded 573/573, no duplicate
IDs or split files; Windows static discovery reports 529 active and 44 skipped,
not a claim about Linux execution. No tests ran during this proof. Linux must
repeat the eight-way `--list` and compare exact IDs including expected status.
Pair contiguous children (1+2, 3+4, 5+6, 7+8) for the four runner jobs. Ideal
serial-child maximum is 455s versus ~931s for today's four serial jobs. If two
processes slow down by 20–50% due to CPU/memory contention, a modeled maximum is
546–683s (9.1–11.4m); active test wall savings of 4–6m are plausible, **not** a
measurement or billing promise. If the runner saturates, there may be no saving.

## Isolation and evidence required

- Do not change Playwright `workers: 1` or `fullyParallel: false`. There are 182
  `resetMockServers` call sites, using global `/reset` endpoints, so two workers
  sharing the current server pair are unsafe. Start the existing mock server
  commands once per child on separate `MOCK_PORT` / `XTREAM_MOCK_PORT` values;
  remove an inherited `PORT` (it takes precedence over these aliases). Ensure
  both health checks reach their own processes and both reset only their own
  synthetic server. Audit every fixed or generated URL. One real issue to fix
  first was `apps/xtream-mock-server/src/app/handlers/get-account-info.handler.ts`:
  the response advertised `localhost:3211` even when relocated. The experimental
  candidate now derives the advertised port from the bound request socket, not
  the Host header, and includes a two-listener real HTTP regression. A local
  synthetic check also launched two real Stalker mock processes on distinct
  ephemeral loopback ports: authenticating the same mock MAC in both and
  globally resetting A preserved B's authenticated status while A required
  reauthentication. This is mock-state proof, not full Electron isolation.
- Use distinct Xvfb displays, independent Xauthority/session bus, `HOME`, XDG
  and `TMPDIR` roots, and distinct local Electron data directories. Window focus
  and single-instance tests must not interfere; no shared clipboard/session or
  desktop. Audit fixed tmp paths, notably the source cleanup screenshots in
  `sources.e2e.ts`. Move those into `testInfo.outputPath()` or prove no shared
  mutable resource; preserve the screenshot assertions/artifacts. The candidate
  now uses `test.info().outputPath()` for both source-cleanup screenshots. Never reuse a
  running real Electron instance, production server, user profile, or browser.
- Reuse the same immutable exact-SHA build bundle and lockfile install on a
  runner. Give each child its own Playwright `--output` path,
  `PLAYWRIGHT_JSON_OUTPUT_FILE` and `PLAYWRIGHT_HTML_OUTPUT_DIR` beneath the
  current artifact trees. These env overrides are supported by the pinned
  reporter implementation. Preserve both child exit statuses and await/reap
  both trees even if one fails; cancellation must clean only owned processes.
  Existing PR failure budgets/retries must not be silently relaxed: within an
  original four-shard job, two independent `--max-failures=3` invocations can
  spend up to six failures. An explicit shared budget or documented fail-fast
  cancellation of the sibling after three final failures is necessary before
  switching the default. Master/manual unlimited behavior remains unchanged.
- Keep exactly four Linux runner jobs and existing artifact names. Put the two
  child JSONs under distinct subdirectories in each artifact. The existing
  `verifyShardReports` supports eight reports with shard descriptors 1..8 and
  rejects missing/duplicate/mixed totals; prove it on the actual eight outputs.
  Validate file/test IDs across all eight, failures and skips, not just totals.
  Preserve platform subsets, source-sync, hosted server and cross-platform
  jobs unchanged. Keep existing required status contexts and no new cache saves.
- Run a bounded synthetic Linux comparison with the same standard runner
  class/OS and exact source: sequential baseline and concurrent children, at
  least three successful repetitions, including concurrent global-reset specs,
  native window/focus, isolated single-instance, playback and cleanup. Measure
  `nproc`, available memory, peak RSS/CPU of both process groups, OOM and timeout
  behavior, and wall times with queue excluded. Run the full eight-child suite,
  compare actual discovered/executed IDs and semantic report status to the
  original, and reject regressions in retries/flakes. Only enable by default if
  the performance gain survives the actual runner and the complete gate passes.

This experiment is deliberately **not activated**: exact partition discovery and
historical modeling are verified, but no real Linux concurrent Electron run
has yet certified CPU headroom, resource isolation, failure budget, or stability.

## Local experimental implementation

`tools/testing/electron/e2e-parallel-experiment.mjs` is an opt-in harness, not
called from any workflow. It refuses Windows, ordinary PR runs, non-GitHub
runners, insufficient CPU/RAM and missing exact runner SHA/run identity. In a
separately approved manual Linux CI experiment, after exact-SHA asset build and
runtime installation, invoke one of the four pairs per existing runner job:

```sh
IPTVNATOR_EXPERIMENTAL_E2E=1 node tools/testing/electron/e2e-parallel-experiment.mjs "$PAIR"
```

The experimental run requires `GITHUB_EVENT_NAME=workflow_dispatch`, and uses
unlimited failure budget for complete qualification (not a change to the PR
failure budget). It assigns independent mock port pairs, temporary/XDG/HOME
roots, DBus/Xvfb sessions and output paths. Both child exit statuses and
`/usr/bin/time -v` samples are retained with host CPU/memory facts. Each pair
writes `dist/electron-e2e-experiment/pair-N/experiment-provenance.json` and
per-child results/HTML/artifacts, no new cache or normal artifact path. Cancellation
signals target the two owned process groups; Linux execution/cleanup still
needs actual qualification. `/usr/bin/time -v` peak RSS is a per-command measure,
not aggregate concurrent allocation; capture process-tree RSS separately during
qualification.

After separately verifying the exact-SHA original four-shard baseline's artifact
provenance and collecting all four experiment pair directories from one run,
compare them with that same Linux checkout's unsharded discovery JSON:

```sh
node tools/testing/electron/e2e-parallel-experiment.mjs --verify \
  baseline-artifacts experiment-artifacts linux-discovery.json "$EXACT_HEAD_SHA"
```

The verifier rejects absent/duplicate/mixed shard totals, IDs, expected skip
status changes, failed outcomes, increased retries and incomplete/mixed/wrong-SHA
experiment pair provenance. It does not certify the baseline SHA by itself;
confirm its original run's GitHub metadata before comparison. The existing
semantic summary tool should also run on the same eight reports. No activation
is implied by passing the synthetic tests or the Windows discovery comparison.
