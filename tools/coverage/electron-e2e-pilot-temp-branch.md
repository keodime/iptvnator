# Temporary one-runner Electron pilot (never merge)

This non-PR experiment branch is intended **only** for the public fork
`keodime/iptvnator`, ref `experiment/ci-electron-pair-linux-dec27`. It replaces
`.github/workflows/e2e-tests.yaml` **on this branch only** with a manual-only
workflow because that existing workflow path is already registered on the fork's
master (workflow ID 468147443). It has no push, pull request, schedule or
workflow-call trigger; no other current workflow has a push branch filter that
matches this ref. Do not open a PR, create a tag, or merge this branch.

After separate authorization to publish and run the one pilot, push precisely
this isolated branch to the fork, inspect the exact remote SHA and verify no
ordinary push-triggered check started, then dispatch with the exact observed SHA:

```sh
gh workflow run 468147443 --repo keodime/iptvnator \
  --ref experiment/ci-electron-pair-linux-dec27 \
  -f confirm=QUALIFY_SINGLE_PAIR -f expected_sha=EXACT_40_CHAR_REMOTE_SHA
```

The workflow refuses to start unless the repository, branch, event, explicit
confirmation and expected current SHA all match. It also checks the actual
checkout, runner prerequisites, CPU/memory, and exact provenance; checkout does
not persist credentials. The job uses one standard `ubuntu-latest` public
repository runner, contents-read permissions, the existing pinned Node/pnpm
versions and exact lockfile; the optional existing pnpm cache is restore-only.
No cache saves, release/website/deploy, package publication or Codecov upload.
Only synthetic discovery JSON, pair result JSON, per-process `/usr/bin/time -v`
and provenance are uploaded for one day. No failure traces/video/HTML are
uploaded. Job timeout 50 minutes. Current historical estimates are approximately
15 minutes of serial test work plus 9–12 minutes concurrent if useful, 2–6+
minutes setup/build/discovery (cache miss may add more), plus runner queue.

The existing Electron asset build runs once. Full Linux `--list` and eight-way
`--list` discovery verify an exact 8-way partition before any app launch. The
pilot executes only pair 2 (subshards 3 and 4 of 8), first serial and then
concurrent with fresh temporary roots. Same exact test identities per subshard,
expected skips, outcomes, retries and successful same-run/same-attempt/same-head
provenance are required. It samples minimum host free memory (not aggregate
process-tree RSS), records runner CPU/memory and per-command time/RSS, checks
ports and X display sockets are released before/after the owned processes. A
failure is a qualification failure, not reason to weaken tests or activate the
experiment in regular CI. Passing one representative pair is pilot evidence,
not proof for the full eight-shard matrix or reproducibility across runs.

The standard public repository runner's usage is free under GitHub's current
[runner policy](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
Manual dispatch against a non-default ref is described in
[GitHub workflow dispatch guidance](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
No runner dispatch has occurred while preparing this local branch.
