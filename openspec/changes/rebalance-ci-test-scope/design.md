# Design

## Context

Measurements come from GitHub run data read with `gh` on 2026-11-18. The
unit-test numbers are from the `test-unit` log of the develop push run
44258470352 (head `2e0c64593`): 1,569 files, 1,142 s of per-file test time,
712 s Vitest wall time.

| Group under `test:unit` | Files | Test time | Share |
| ----------------------- | ----: | --------: | ----: |
| `tests/unit/scripts`    |   224 |     388 s | 34.0% |
| `tests/unit/apps`       |   444 |     373 s | 32.7% |
| `tests/unit/acceptance` |   138 |     181 s | 15.8% |
| packages                |   563 |     115 s | 10.1% |
| other                   |   200 |      85 s |  7.4% |

Job durations on the last five develop pushes: `test-unit` 795-1,222 s (test
step 713-1,120 s), `acceptance-tests` 139-191 s (test step 68-91 s), `lint`
68-107 s. CI Integration medians from the pipeline audit: `migrate` 3.0 min
(p90 5.3), `smoke` 1.8, `test-e2e-smoke` 5.2 (p90 5.7), chained to about ten
minutes.

Active changes that touch the same ground: `reduce-development-builds`
(introduces `development-build-policy`), `make-core-ci-hosted` (introduces
`ci-runner-policy`, whose placement requirement says hosted placement keeps job
inventory, event coverage and dependencies; this change alters dependencies
and one job's events on purpose, not its placement), and
`retire-acceptance-byte-pins` (adds the required-checks guard in
`tests/unit/workflows/required-ci-checks.test.ts`, which every workflow edit
here must keep green).

## Goals and non-goals

Goals: every test that runs on the path to `develop` today still runs on every
event that reaches it; pull requests stop paying for duplicate work and wait
less for the unit tests; the required integration path gets shorter without
renaming or removing a required check; two guards that matter get a CI home.

Non-goals: deleting, skipping or weakening any test; skipping a unit test
because of what a pull request changes; a hand-maintained list of test files;
changing the local preflight, hooks or acceptance tests; changing branch
protection.

## Decisions

### 1. Acceptance runs once, in its own job

`scripts/verify/unit-tests.mjs` appends `--exclude tests/unit/acceptance/**`
(Vitest's CLI `--exclude` adds to the configured excludes) to a run without
test filters. Whether the arguments carry filters is decided by Vitest's own
CLI parser (`parseCLI` from `vitest/node`), so `-t acceptance`, `--shard=2/3`
and anything after `--` are options, not filters, and keep the exclusion. With
filters the runner adds nothing and Vitest's filter matching decides: every
form Vitest accepts for a path inside the directory runs those files
(root-relative or absolute, either slash, `file:line`, a fragment such as
`issue-2153`, a bare file name), including
`bun run test:unit -- tests/unit/acceptance/<file>`, the factory check tool's
documented form. The exclusion only ever removes acceptance files, so dropping
it for a filter that matches none of them selects exactly the same files.

History: a first draft dropped the exclusion for any argument containing
"acceptance", so `-t acceptance` ran the whole directory (review round 6,
c1.5). The fix accepted only a root-relative or absolute path, so a fragment
or file name selected nothing (review round 8, c2a.10), and it dropped the
exclusion for a path after `--`, which Vitest does not read as a filter, so
that run executed all 134 acceptance files. The runner tests now check what
Vitest actually selects for each form, through
`tests/unit/scripts/support/vitest-run-files.mjs`.

The `acceptance-tests` job stays: it has no `if` and no secrets, so it runs on
fork pull requests, and `issue-2153` pins its id and `ci-gate` wiring. Its
"no tests executed" guard stays in `scripts/verify/acceptance-tests.mjs`.
Real-database acceptance files keep running in `migrate`; in both Vitest
suites they skip without a database URL, as before.

Equivalence: on a push to `develop` the set of files executed by `test-unit`
plus `acceptance-tests` is unchanged; the acceptance files now execute once
instead of twice. The local preflight runs `test:unit` only, so after this
change it no longer runs acceptance tests; adding an acceptance stage there
belongs to the pre-push workstream (#2710), which owns
`scripts/verify/ci-preflight.mjs`.

### 2. Every unit file once across six shards (AL-3450)

On every event that runs the long tests (§9 and §10), `test-unit` runs
everything Vitest selects outside `tests/unit/acceptance/`. The matrix has
one dimension, `shard`, with values 1 through 6. Each job runs
`bun run test:unit --no-coverage --shard=<i>/${{ strategy.job-total }}`.
GitHub supplies the denominator from the matrix size. The runner treats
`--shard` as an option, so the acceptance exclusion still applies (§1).

How Vitest shards (5.0.5, read in `node_modules/vitest`): the pool sorts the
selected files by the SHA-1 of their root-relative path, written with forward
slashes on every platform, and gives each shard an equal count
(`BaseSequencer.shard` and `calculateShardRange`). The split is therefore the
same locally and on GitHub for the same file set. `vitest list
--filesOnly` does not apply `--shard`, so the tests ask Vitest for each shard
through `getRelevantTestSpecifications` and the configured sequencer's
`shard`, the calls the pool makes
(`tests/unit/scripts/support/vitest-run-files.mjs`). Each argument list is
resolved in its own process, because Vitest 5.0.5 carries a CLI `--exclude`
into later instances created in the same process.

`tests/unit/scripts/unit-test-shards.test.ts` reads the shard numbers and the
run line from `ci.yml` and checks that the shards together run exactly the
unsharded `test:unit` list, each file once and none of the acceptance
directory, and that `test:unit` plus the acceptance job run exactly what
Vitest's configuration includes. A runner that dropped `--shard` fails it.

The shards wait for `lint` and `typecheck`. Only a `merge_group` failure
cancels sibling shards. The required `ci-gate` reads `needs.test-unit.result`
and requires all shards to succeed whenever the job runs. No required check
name changes.

Coverage: the shards collect none. Until AL-3537 each uploaded a report of its
own files, which nothing in CI or the repository read. Vitest's blob reporter
and `--merge-reports` are the way to build one report if it is ever needed.

#### Why six shards (26 December 2026)

Six successful merge groups (51898266967, 51898264916, 51898263496,
51895740415, 51895735469 and 51894678735) each ran 2,362 to 2,364 unit
files. Replaying Vitest's assignment matched all 18 recorded shard lists.
For each shard, divide the test step's elapsed time using Vitest's reported
test percentage. Allocate that part in proportion to logged file times and
the rest evenly per file. Regroup the files and add that run's mean time
outside the test step to each new job.

| Shards      | Median slowest job | Median total runner time per group |
| ----------- | ------------------ | ---------------------------------- |
| 3 observed  | 742.5 s            | 1,936 s                            |
| 6 projected | 415.8 s            | 2,101 s                            |
| 8 projected | 338.6 s            | 2,211 s                            |

Six shards cut the projected slowest job by 44% for 8.5% more runner time.
Across three simultaneous groups, six shards need up to 18 of 60 shared
runner slots, versus 24 for eight. Other jobs also need those slots and
can finish later. These projections exclude runner wait and do not predict
end-to-end queue time. If contention outweighs the gain, revert the matrix
and its test to three shards.

#### Original split (November 2026)

The original choice was three shards. Per-file test times come from the `test-unit` logs of
three develop pushes (runs 44258470352, 44245610411 and 44240784778, whose
jobs took 795, 1,169 and 1,222 s; the last five develop pushes took 795 to
1,222 s, median 1,047). The model gives each file its logged test time plus
an even share of the import, environment and setup time Vitest reports
(0.48 to 0.74 s per file), assigns files as Vitest does, divides each shard's
total by the observed parallelism (2.7 workers on the 4-vCPU runner), and adds
Vitest's start and report time (11 to 19 s), the job's setup (75 to 92 s:
checkout, canvas packages, Node, Bun, `bun ci`) and its post steps (about
6 s).

| Shards            | Slowest shard job, three runs | Billed minutes per run |
| ----------------- | ----------------------------- | ---------------------- |
| 1 (no acceptance) | 11.7, 17.0, 17.8 min          | 12, 18, 18             |
| 2                 | 6.7, 9.5, 10.1 min            | 14, 20, 21             |
| **3 (chosen)**    | **5.0, 7.0, 7.4 min**         | **17, 21, 23**         |
| 4                 | 4.3, 5.8, 6.2 min             | 18, 24, 25             |

Three shards put the slowest shard job at about 7 minutes on the slower
runners that set the median, inside the 7-8 minute target, and still above
`format` (224 to 275 s), the next longest job on develop pushes. Four would
save about one more minute of wall time for one or two more billed minutes per
run; two would leave about 10 minutes on the slower runners.

Minutes trade: each shard repeats about 1.3 to 1.5 minutes of setup, and
GitHub rounds each job up to a whole minute, so billed minutes for
`test-unit` rise from about 12-18 to about 17-23 per run (3 to 5 more), while
its wall time falls from about 12-18 minutes to about 5-7.5. The repository is
public, so hosted minutes cost nothing today; on a private plan this is the
trade to weigh. Real timings come from the pull-request run.

Equivalence, from Vitest's own selection on this branch: `test:unit` before
this change (`vitest run --coverage`) ran 1,567 files. `test:unit` now runs
1,433 for a push to `develop`, a `merge_group` run and a develop pull request
alike; `acceptance-tests` runs the other 134; none is missing, extra or run
twice. The three shards hold 478, 478 and 477 of the 1,433, with no overlap.

What was withdrawn. The first version of this change skipped the factory-pack
tests (`tests/unit/scripts/archon-*` and `factory-*`) on develop pull requests
that touched none of their inputs, after a static analysis of each test's
imports and repository reads. Review rounds 6 and 8 kept finding shapes it
missed; in round 8, 22 of 23 constructed shapes that read outside the inputs
were cleared. The saving was about 36 s of test time in a test step whose
median is about 971 s. A heuristic that keeps missing shapes is not worth
that, so the selection, its analysis, its derived full-run triggers and their
tests were removed (2026-11-18), and sharding cuts far more wall time without
skipping anything. What remained of `scripts/verify/ci-test-scope.mjs` was
the instant-nav decision (§7), now `scripts/verify/instant-navigation-scope.mjs`.

### 3. Required integration path

History: `smoke` has needed `migrate` since the repository's first commits,
with no recorded reason; in `480d602dc` (#2158) its `if` was widened so a fork
pull request still reports `smoke` as a fork rejection. `test-e2e-smoke`
gained `needs: smoke` when it was added in `1ad503553`, also without a stated
reason. `test-e2e` waits for both since `b4439fecd` to serialize self-hosted
capacity.

`test-e2e-smoke` applies its own migrations, Payload migrations and seed, and
starts its own donor and admin servers, so it depends on neither job. The
change removes only its `needs: smoke`. Without `needs`, its `if` (no
`always()`) still excludes fork pull requests, so `e2e-smoke-gate` still sees
`skipped` there and fails closed with `migrate` blamed first. `smoke` keeps
`needs: migrate`: a broken migration still fails fast there, the `issue-2201`
acceptance assertion that `smoke` waits for `migrate` stays true, and removing
it would save little because `test-e2e-smoke` (5.2 min) is now the longest
leg. Predicted required path: max(`migrate` + `smoke` ≈ 4.8 min p50,
`test-e2e-smoke` ≈ 5.2 min) ≈ 5.5 min, down from about 10. The cost: when
`migrate` or `smoke` fails, `test-e2e-smoke` still runs (about 5 hosted
runner-minutes; the repository is public, so minutes are free).

`test-e2e` keeps `needs: [smoke, test-e2e-smoke]` unchanged. Required check
names and the gates' `needs` lists do not change.

Later, on 2 December 2026 (AL-2671), `test-e2e` stopped waiting for `smoke`
for the same reason: it builds its own database and servers. It now has
`needs: [test-e2e-smoke]`; `docs/ci.md` owns the current graph.

### 4. Axe spec: not promoted

The spec that best covers sign-in is `tests/e2e/accessibility.spec.ts`
(homepage, `/login`, `/register`, label and contrast checks). It runs in no CI
workflow (`test:a11y` is referenced only by `validate:full`), so it has no run
record. The five axe specs in the advisory production gate
(`data-table-accessibility`, `shared-primitive-contrast`, `ui-sdk-rating`,
`ui-sdk-sortable-list`, `ui-sdk-web-studio-column-order`) mount shared
components in network-aborted fixture pages; none covers sign-in or giving.
No axe spec covers `/checkout` or the donate flow. A required check must not
be promoted without a clean record, so nothing is promoted. What a promotion
needs is in the report: a burn-in of `accessibility.spec.ts` in the advisory
job and a clean record over enough runs.

### 5. `verify:shadcn-config` in the lint job

One step, `bun run verify:shadcn-config`, after the other `verify:*` steps in
`lint`. It runs in under a second, needs only the installed dependencies, and
makes the `base-maia` invariant blocking through `ci-gate`.

### 6. Debug-prerender diagnostics on a failed build

`scripts/verify/ci-build.mjs` records the id of an app whose `next build` step
fails into `$RUNNER_TEMP/ci-build-failed-apps` when running in GitHub Actions
outside Vercel. A new `--debug-prerender` mode reads that record and rebuilds
each recorded app with `bun run --cwd apps/<app> build -- --debug-prerender`
under the CI environment wrapper. It refuses to run when `VERCEL` is set or
outside GitHub Actions. The `build` job gains one step with `if: failure()`
that runs this mode; it does nothing when the failure happened before an app
build (for example in shared packages). The normal build command never carries
the flag, so Vercel, which runs `bun run build:<app>`, cannot deploy a debug
build. The step has its own `timeout-minutes: 6` (review round 6, c2.2):
setup takes about 1.5 minutes and the compile step up to about 5 on recent
runs, so the rebuild ends inside the 15-minute job limit and the job ends
failed with the compile error, not cancelled at the limit. Cost: nothing on a
green build; one extra app build, at most 6 minutes, on a red one.

### 7. `instant-nav` on develop pull requests

The job's `if` adds same-repository pull requests into `develop`. A first
step, `node scripts/verify/instant-navigation-scope.mjs`, decides whether the
change set can affect the guards, and runs only for a pull request into
`develop` (`if: github.event_name == 'pull_request' && github.base_ref == 'develop'`);
when it clears the change, every later step is skipped and the log says why.
Each later step runs unless the event is a pull request into `develop` and the
step's output is exactly `false`
(`github.event_name != 'pull_request' || github.base_ref != 'develop' || steps.scope.outputs.run != 'false'`).
On production pull requests, production pushes and dispatch the decision step
is skipped and the guards run, so they never depend on the script. On
`develop` a script that writes nothing (GitHub reads a missing output as `''`)
runs them, and a script that fails fails the job, because the later steps
carry an implicit `success()`. History: a first draft gated the steps on
`run == 'true'`, which would have let a broken script skip every production
guard while `e2e-gate` saw a successful job (review round 6, c2.1); the next
ran the decision step on every event, so a failing script would have failed a
production job that does not need it (review round 8, c2b.1). A unit test runs
the script exactly as the job does, with a temporary `GITHUB_OUTPUT`, and the
workflow test evaluates the decision step and every later step for each event,
for the outputs `true`, `false` and missing, and for a failed decision step.
Inputs: `apps/donor/**`, `packages/**`, `tooling/**`, `vendor/**`,
`scripts/**` (the donor Next.js
configuration imports several root scripts), `tests/e2e/**`,
`playwright*.config.ts`, the root manifests and lockfile, `turbo.json`, root
`tsconfig*.json` and `.github/workflows/ci-integration.yml`. An unknown change
set runs the guards. The checkout gains `fetch-depth: 0` so the diff can be
computed. Production pull requests, production pushes and manual dispatches
always run the guards, and `e2e-gate` still needs the job on production.

**A second decision for the staff idle limit spec (AL-2671).** The same job
builds Mission Control in production mode against the Supabase stub and runs
`tests/e2e/staff-idle-limit.spec.ts`; only a production build proves the
idle limit. A browser spec for a protection may not be skipped by the pull
requests most likely to break it, so the script writes a second output,
`idle=`, from its own inputs: `apps/admin/**`, every app's `proxy.ts`, and
every input above except `apps/donor/**` (`packages/**` holds the idle
reporter and its request reader, `packages/database/session-activity.ts`,
`packages/auth` and `packages/api/src/auth`). The donor build, server and
guards keep `steps.scope.outputs.run`, the spec's step uses
`steps.scope.outputs.idle`, and the shared setup runs unless both are exactly
`false`; the fail-safe rules above apply to each output. No other job builds
Mission Control for production on a develop pull request: the browser jobs
start it with `next dev`, and `build` compiles only what `compilation-plan`
requests for build inputs. So the spec could not ride another job. The
minutes, on a pull request that changes only a Mission Control screen:
widening `run=` to Mission Control would run the setup, the donor build, the
guards and the spec, that is the guards half (about 2.5 runner-minutes, see
Risks) plus the spec; the second output runs the setup and the spec only. On
a pull request that changes only a donor screen a widened `run=` would also
run the spec; the second output runs only the guards. The spec's step took 104-131 s on a 20-core workstation; its time
on a hosted runner is first measured by the pull request's own run. The
workflow test evaluates every later step for each event and every pair of
`true`, `false` and missing outputs; the CLI test runs a Mission Control
change and a donor change through real git.

The dead `continue-on-error` expression is removed: it is true exactly on
develop pull requests and pushes, so once the job runs on develop pull
requests it would turn a guard failure into a green job. The job is not added
to `e2e-smoke-gate`, `integration-gate` or `develop`'s branch protection. The
required-checks guard treats it as advisory because no `develop`-required job
needs it. Production's `e2e-gate` does need it, so its steps keep the rule for
jobs a required check reaches: the `|| true` after printing the donor log, just
before an unconditional `exit 1`, is gone (review round 8, c2b.2).

`development-build-policy` is introduced by the active change
`reduce-development-builds` and is not in `openspec/specs`, so OpenSpec cannot
build a MODIFIED delta against it. The exception is an ADDED requirement in
that capability that names the scenario it qualifies; when both changes are
archived, the requirement joins the capability next to the rule it qualifies.

**Explicit supersession of one `reduce-development-builds` clause.** That
change's `design.md` says "Instant-navigation compilation runs only for
production or explicit QA/manual integration checks", and its task 1.4 says
"restrict instant-navigation builds to checkpoints". On the owner's
2026-11-18 "yes" (see `proposal.md`), this change supersedes exactly that
clause for one case: a same-repository pull request into `develop` whose
changes can affect the `instant()` guards gets one donor production build, in
the non-required `instant-nav` job. Everything else in
`reduce-development-builds` stays binding: develop pushes compile nothing,
routine develop pull requests compile only dependency and build inputs in the
`build` job, `ci-gate` accepts a skipped build only after a successful
no-build plan, and the required migration and smoke jobs keep running. This
follows the form `complete-repository-modernization` used for its own
supersession of a `reduce-development-builds` clause, and
`docs/ai/document-authority.md`'s rule that an intent conflict follows the
explicit supersession, not file age.

That precedent also added a pointer at the top of
`reduce-development-builds/design.md`, and this change adds the same kind of
one-line pointer there, so the supersession is recorded on both sides (review
round 8, c2b.3). `docs/ai/document-authority.md` also asks that a superseded
clause be edited itself; amending that change's design line and its task 1.4
is left to its owner, because this change edits exactly one line of another
active change (task 9.4). Archive order:
`reduce-development-builds` first, because it introduces the capability and
the requirement this one qualifies; archived the other way round,
`openspec/specs/development-build-policy` would briefly hold only the
exception.

### 8. Next.js dev-server lock (gap check row R2)

Two Core scripts delete Next's dev-server lock: `devServerCommand` in
`tests/e2e/playwright-shared.ts` removes `apps/<app>/.next/dev/lock` before
every Playwright-launched `next dev` ("crashed runs leave it behind and block
the next start"), and `clearStaleNextLocks` in `scripts/verify/ci-build.mjs`
removes every file named `lock` under `apps/*/.next`, including a running dev
server's, whenever no `next build` is running. Both predate the installed
lock (`0047e6503`, 2026-02-21; `4d045bded`, 2026-05-16).

At Next.js 16.4.5 the lock is an operating-system lock taken by the dev
bundler (`server/lib/router-utils/setup-dev-bundler.js` calls
`Lockfile.acquireWithRetriesOrExit(<distDir>/lock, 'next dev', ...)`), and the
operating system releases it when the process dies. Experiment on this native
Windows 11 host, 2026-11-18, donor on port 3417, no deletion between runs:

1. `next dev` printed Ready after 3.5 s; `.next/dev/lock` appeared 11 s after
   start, once the bundler initialised.
2. `taskkill /T /F` of the process tree. Afterwards the lock file was gone and
   the port was free.
3. A second `next dev` printed Ready after 2.6 s and acquired the lock again
   after 9 s.

So a killed dev server does not block the next start on Windows. On POSIX the
lock file stays behind but unlocked, and the next start re-acquires it. The
deletions only let a second server start against a live server's `.next/dev`
(POSIX), which is what the guide's "reuse the running dev server" behaviour
exists to prevent. Decision: `devServerCommand` runs only the app's
`dev:playwright` script, and `clearStaleNextLocks` never deletes anything
under `.next/dev`; it still clears build locks elsewhere under `.next` after
waiting for running builds, as before.

Consequence for local runs (review round 6, c2.5): a `next dev` already
running for the same app on another port (`bun run dev:donor` on 3000 while
Playwright wants 3005) holds the lock, so Playwright's own server would exit.
Outside CI, `devServerCommand` therefore first runs
`tests/e2e/dev-server-lock.mjs <app> <port> <hostname>`. It reads the server
Next.js records in the lock (URL and PID) without touching the lock, and when
that process is alive and listening on its port it exits 1 with a message
naming the server, the command to stop it, and how to restart it on
Playwright's port so Playwright reuses it. A stale lock from a dead process,
or a process not listening, lets the start go ahead and leaves the decision to
Next.js. CI keeps the plain command: its jobs start each server once and set
`PLAYWRIGHT_REUSE_EXISTING_SERVER=1`. Checked on this Windows host on
2026-11-18 against a lock taken through Next's own native binding: the
recorded server is readable while the lock is held, a second acquire fails,
the check exits 1 with the message, and after the holder exits the lock file
is gone and the check exits 0.

### 9. One full test per landed commit (AL-3537)

The merge queue tests the commit that becomes `develop`, and the push of that
commit then ran the same jobs again. From 19 to 22 December 2026, 60 of 66
pushes had a green queue run on the same commit in every workflow; the other
six were merges from before the queue. The repeat found no defect the queue
had missed, turned five pushes red on commits the queue had passed, and used
about 88 runner-minutes for each push that finished.

- **Triggers go, jobs do not skip.** A job that skips still reports a check,
  and GitHub counts it as a pass. A release pull request shares its commit
  with `develop`, so a skipped `ci-gate` from the push could cover its failed
  one (`docs/ops/release-job.md`, step 4 of the switch-on).
- **The proof reads job results, not run results.** On 18 of those 60 pushes
  CI Integration's queue run had not finished when the push started, although
  its required jobs had. The proof matches whole job names, so the job of a
  called workflow (`caller / job`) never counts, reads every page of jobs, and
  sees a re-run job's latest attempt.
- **In doubt it tests.** A missing result or a failed read starts the three
  workflows. If GitHub refuses one start, the others are still tried and the
  error names the one to start by hand.
- **Every push gets its own proof at once.** Only the Shadscan report has a
  concurrency group. A group on the whole workflow would hold the proof, which
  takes seconds, behind a scan that takes minutes, and a newer push would then
  cancel it while it waited. In `ci.yml`, which has such a group, 7 of the last
  30 `develop` push runs ended cancelled. GitHub allows `concurrency` on a job
  that calls a reusable workflow, and `shadscan.yml` has no group of its own to
  clash with.
- **CI Integration and the oracles keep their push trigger.** `test-e2e` runs
  on `develop` only there, and `oracles.yml` no longer runs in the queue.
- **A `test-e2e` failure on that push fails the run.** `continue-on-error`
  reported it as a success: 3 of the 91 finished `develop` push runs read on
  2026-12-22 were green with a failed `test-e2e` (16, 17 and 19 December).
  It stays out of the queue: a failure rate of about 3 in 100 there would
  throw out healthy entries and restart those behind them.
- **One issue tells a person, at the first landing or timer after the run
  ends.** GitHub emails whoever started a run, and the queue's bot starts
  these, seven failed `develop` runs on 21 and 22 December 2026 among them.
  `develop-alert.yml` asks GitHub which runs failed in the last three days and
  reports those its own comments do not list, so a late start or a quiet
  weekend loses nothing. It has an hourly timer and also starts at each push to
  `develop`: in its first four hours on `develop` GitHub did not start the
  timer once while five CI Integration runs failed, and the daily timer of
  `mirror-ci-images.yml` started 5 to 8 hours late on each of six days. GitHub
  lists a pull request under its head branch, a fork's too, so the alert names
  the events it reports instead of those it leaves out. A run whose job reached
  its time limit stays unreported: the run and its jobs both read `cancelled`,
  as a replaced run's do, and telling them apart takes a call for each
  cancelled job. It finds the issue by a marker in the body, as the Shadscan
  report does. AL-3618 changed two things here: a cancelled run that had
  started a job is reported, and a failure that repeats is counted instead of
  posted again, which needs a checkout of the script and the workflows
  (`docs/ci.md`, "After a commit lands"). Two faster forms were rejected. The
  runner guard (rule R3) lets no `workflow_run` workflow write. A last job in
  each workflow that a push starts would give `ci-integration.yml` and
  `oracles.yml` a write permission that their tests forbid, and a mistake in it
  could stop every merge.
- **The conditions for a `develop` push inside `ci.yml` stay.** They are inert
  now, and restoring the trigger then restores the whole behaviour.
- **Limit: a commit that bypassed the queue.** The manual run of `ci.yml` has
  no earlier commit to compare with, so its four comparisons (new migrations,
  comments, UI suppressions and the service-key ceiling) compare `develop`
  with itself. `docs/ci.md` ("After a commit lands") says how to run them by
  hand. The queue's ruleset has no bypass actor, so this needs an
  administrator to change the settings first.

### 10. Broken changes stopped earlier (AL-3450)

From 22 December 07:38 UTC to 23 December 2026 the queue tested 213 groups. 128
landed and 61 failed. Reading the logs, about 13 failed only on a test that
passes when run again, about 14 on a genuinely broken change, and about 34 were
good changes queued behind a broken one.

- **Pull requests run the tests that name their changes.** Of the broken
  changes, three failed a root unit test that names a file they changed and two
  failed a test that scans all source. The search authors already run finds the
  first kind; `SOURCE_GUARDS` adds the second. The median landed change selects
  about five files.
- **Rejected: Vitest's own `--changed`.** It follows every import, so one change
  in ten selects about 300 of 2,250 files, and listing them did not finish in
  110 seconds on a loaded workstation. It would have caught one more broken
  change of the 14.
- **Rejected: retries and repeat runs.** The failures that pass when run again
  came from the order of animation frames or page loads. Forty repeats on a
  loaded machine did not show them. A retry would have hidden one real defect.
- **Compile errors report early.** Seven groups knew of a type or lint error
  after 1 to 5 minutes and reported it after 12 to 25, because `ci-gate` waits
  for the shards. The shards now wait for `typecheck` (median 1.6 minutes). They
  still end before the slowest database job (median 19 minutes), so a passing
  group takes no longer.
- **Lint errors report early too.** The first version left `lint` out of that
  wait. On 23 December a queue group failed `lint` after 1.3 minutes and
  reported it after 12.7, because the shards still ran
  (run 51284098902). `lint` takes about a minute longer than `typecheck`, and
  in 27 passing groups after the change `ci.yml` never finished last.
- **The first red shard ends the others in the queue.** This reported unit
  failures 0.5 to 6 minutes sooner. No group had failures in two shards, so
  nothing was hidden in that period; a later group could hide one.

- **A change to the database is checked early.** In the week to 23 December 2026
  the queue ran `ci-integration.yml` 389 times. All 29 failures were in a
  database job, which a pull request no longer ran. Six broken changes, behind
  18 of the 29, failed either a suite they had edited or one that reads the
  whole schema. `affected-database` runs those two kinds.
- **Rejected: every database suite that names a changed file.** The search
  `affected-tests` uses selects 33 to 41 database suites for three of the four
  changes tried, 7 to 10 minutes of tests, because many suites share a helper.
  Of the changes that the two kinds above miss, it caught neither of the two
  tried.
- **Rejected: reading the migration's SQL without a database.** It would have
  caught four of the nine broken changes. `docs/ai/rules/testing.md` forbids it,
  because the text does not show what the catalog ends up holding.
- **What it misses.** Three broken changes failed only because an earlier suite
  had left rows in the shared database. For two of them the cause was a shared
  cleanup with a table list written by hand, which is repaired separately. Six
  failures were timing, network or Postgres errors that no early check stops.
- **It uses runners the queue also needs.** GitHub ran at most 60 jobs at once.
  On 22 December at the busiest time, queue jobs waited up to 12 minutes for a
  runner. About 16 pull requests a day change the database, at about four
  runner-minutes a run. One failed queue group uses more than 75
  runner-minutes, and three groups often fail together.

### 11. The slow mail job is split behind its required name (AL-3450)

`local-supabase-auth-mail-b` had grown from a median of 18.3 minutes on
23 December 2026 (from 14:47 UTC) to 29.9 on the morning of 25 December, with a
longest successful run of 37.5 (run step 34.9 of its 40-minute limit).
`local-supabase-auth-mail-a` stayed near 17.4, longest 20.7.

Minutes per spec, from the job logs of successful merge queue runs of
24 and 25 December: the time between Playwright's result lines, so hooks count.
"Typical" is the median of the last 6 of 16 runs spread evenly over the period
(5 for `auth-bank-evidence`, which is new); "slow" is the median of the 6
longest runs after 18:00 UTC on 24 December.

| Spec                            | Tests | Typical | Slow | Job   |
| ------------------------------- | ----- | ------- | ---- | ----- |
| `auth-request-scope-reads`      | 11    | 5.8     | 6.0  | `a`   |
| `cms-local-happy-path`          | 10    | 3.4     | 3.7  | `a`   |
| `auth-worker-record`            | 7     | 2.1     | 2.2  | `a`   |
| `auth-sign-in-through-core`     | 9     | 1.0     | 1.1  | `a`   |
| `missionary-independent-work`   | 4     | 0.8     | 0.9  | `a`   |
| `auth-add-partner`              | 1     | 0.6     | 0.7  | `a`   |
| `auth-operator-area`            | 4     | 0.5     | 0.7  | `a`   |
| `auth-worker-not-set-up`        | 1     | 0.5     | 0.6  | `a`   |
| `auth-signup-confirmation`      | 2     | 0.4     | 0.4  | `a`   |
| `auth-session-cookie`           | 42    | 8.1     | 10.5 | `b-1` |
| `auth-accounting-doorway`       | 13    | 3.0     | 4.1  | `b-1` |
| `auth-field-accounts-doorway`   | 5     | 0.7     | 0.9  | `b-1` |
| `auth-bank-evidence`            | 1     | 0.4     | 0.5  | `b-1` |
| `auth-members-invitations`      | 9     | 2.5     | 3.3  | `b-2` |
| `auth-member-care`              | 8     | 2.0     | 2.5  | `b-2` |
| `auth-resource-library`         | 5     | 1.9     | 2.6  | `b-2` |
| `auth-starting-guide`           | 6     | 1.2     | 1.7  | `b-2` |
| `auth-crm-reads`                | 8     | 1.1     | 1.4  | `b-2` |
| `auth-password-recovery`        | 3     | 1.0     | 1.2  | `b-2` |
| `auth-sealed-care`              | 1     | 0.9     | 1.2  | `b-2` |
| `auth-sites-settings`           | 6     | 0.8     | 1.1  | `b-2` |
| `auth-approval-policy-settings` | 3     | 0.4     | 0.5  | `b-2` |
| `auth-two-organizations`        | 2     | 0.3     | 0.4  | `b-2` |

- **Two jobs and a gate.** The halves hold 12.2 and 12.1 typical minutes, 16.0
  and 15.9 slow ones. Setup and the servers' start add about 3 to 3.5, so the
  estimate is about 16 minutes, and just under 20 on a slow runner, plus the
  pages that both jobs now compile (not measured). `auth-bank-evidence` stays
  with `auth-accounting-doorway`, `auth-sealed-care` with `auth-member-care`
  and `auth-starting-guide` with `auth-resource-library`, because each pair
  opens the same pages.
- **The required name stays.** GitHub requires `local-supabase-auth-mail-b` by
  name, so it becomes a gate like `e2e-smoke-gate`: it runs whenever the long
  tests run and fails unless both jobs succeeded.
- **Cost.** One more test job per queue group, which repeats about 3 minutes of
  setup, and a gate of a few seconds that starts when both have ended.
- **Rejected: moving specs from `b` to `a`.** The two hold about 48 slow
  minutes together, so each would still take about 27.
- **Rejected: a third part.** The longest job would then be `a`, so the queue
  would gain about nothing for three more jobs in its three groups.

#### Five independent mail jobs (AL-3450, 26 December 2026)

After the first split, the last 14 passing Local Supabase merge groups through
05:00 UTC (runs 51889041956 to 51898266842) took median job times of 17:40
for `a`, 19:14 for `b-1` and 19:51 for `b-2`. Split all three. Each new job
starts its own stack and app servers. The required `a` still runs the seeded
CMS journey in strict mode. The required `b` reads all four results and fails
if any part fails, is cancelled or is skipped when tests should run.

The 23 specs in the table above still match the configuration. These are the
new assignments and sums of the historical per-spec minutes, before setup.

| Job   | Specs (omit the `auth-` prefix)                                                        | Typical | Slow |
| ----- | -------------------------------------------------------------------------------------- | ------- | ---- |
| `a`   | Original `a` except request-scope-reads, add-partner and operator-area                 | 8.2     | 8.9  |
| `b-1` | session-cookie                                                                         | 8.1     | 10.5 |
| `b-2` | Original `b-2` except member-care, sealed-care, password-recovery and sites-settings   | 7.4     | 9.9  |
| `b-3` | accounting-doorway, field-accounts-doorway, bank-evidence, member-care and sealed-care | 7.0     | 9.2  |
| `b-4` | request-scope-reads, add-partner, operator-area, password-recovery and sites-settings  | 8.7     | 9.7  |

Keep the three pairs that compile the same pages together. Moving
`sites-settings` to `b-4` lowers the estimated median by 27 seconds. A sixth
job would repeat setup while leaving the longest single spec intact.

For each sampled run, reserve one minute of each mail step for starting the
servers. Divide the rest of that step among its original specs in proportion
to their typical minutes above. Sum those seconds for each new group and add
the minute back. Keep each job's measured time outside the mail step and use
that run's median of the three overheads for each added job. Keep the proof
and gate durations. Compare the longest of the proof, `a` and the slowest
`b` part plus its gate, assuming simultaneous starts.

The median path falls from 20:17 to a forecast 14:28 (29%). Allowing 30 to
90 seconds for server startup gives 14:18 to 14:38. Multiplying the medians
by the 721 successful merge groups in the preceding 30 days gives 244 to
174 cumulative hours on this path. Summing job durations per run first gives
822 to 912 runner-hours over the same volume. Standard hosted runners are
free here. These estimates exclude new page compilation costs and runner
waits. Actual median elapsed time from workflow creation was 22:07. Two more
jobs per group can increase contention, and other required workflows can
still finish later. Compare both wait and execution time after merge.

#### The CRM journeys move to the shortest mail job (31 December 2026)

Run 53003567586 tested the CRM lists, relationships and duplicates for the
first time. Its mail steps took 13:14 for `b-1`, 25:59 for `b-2`, 17:25 for
`b-3` and 9:40 for `b-4`. `auth-crm-lists` (6:37) and `auth-crm-reads` (1:29)
move from `b-2` to `b-4`, which runs with the same settings. By those times
`b-2` needs about 18 minutes and `b-4` about 18.

#### The largest mail job is split (1 January 2027)

`b-3` had grown to 13 specs, and its test step to twice its length. Over the 101
passing runs from 30 December to 1 January the median was 15 minutes. Over the 13
passing runs of 1 January alone it was 29, between 23 and 31.

In the same three days the job lost its runner six times: in runs 52997603543,
53018695395 and 53033043709 on 31 December, and in 53097347221, 53104902763 and
53105278423 on 1 January. No other mail job did. In none of them did GitHub report
a failed test. Two of the six still have a log. Both end with "The runner has
received a shutdown signal" during `auth-sealed-care`. The other four logs are
gone.

One machine compiles the pages of three development servers, so the likely cause
is memory. This is not proved. Length alone explains little: the runner was lost
after 13 to 22 minutes, and other runs passed after 31.

`b-5` takes accounting-doorway, bank-evidence, the two field-accounts specs,
member-care and sealed-care. `b-3` keeps the three donor login specs, which need
the donor app's own address zone, and the Support specs. So the Member Care specs
no longer run after the donor specs on the same machine. They do still run
together, so `b-5` can lose its runner too. The required check then fails as
before, and the next step is to measure memory in that job. The queue starts one
more job for each merge group.

### 12. The slow program database jobs are split into four shards (AL-3450)

#### First split, 25 December 2026

After #3802 split `local-supabase-auth-mail-b` (bringing all three mail jobs to
18.8 to 20.1 minutes at the median across 15 passing merge-queue runs, max 21.8),
the database program shards became the slowest required work in the merge queue.
Across those 15 runs, `migrate-program-2` took a median of 26.6 minutes (max
34.6), `migrate-program-1` 25.4 (max 33.0) and `migrate-program-3` 20.2 (max
25.2); `migrate-release` took 17.3 and `migrate` plus `smoke` about 16.5 to
16.7. Every new feature-issue directory had been appended to `migrate-program-2`.

Per-file medians from six passing merge-queue runs on 25 December 2026 (68.4
test minutes total against 78.7 whole-job minutes across the three shards, so
setup, seed and Vitest import overhead average about 3.4 minutes per shard):

| Shard               | Scope                                                  | Files | Test median (min) | Est. total (min) |
| ------------------- | ------------------------------------------------------ | ----: | ----------------: | ---------------: |
| `migrate-program-1` | `issue-2681/[!w]*`                                     |    91 |              16.9 |            ~20.3 |
| `migrate-program-2` | `issue-267[4-9]/*`                                     |   132 |              17.4 |            ~20.8 |
| `migrate-program-3` | `issue-267[0-3]/*`, `issue-2681/w*`                    |   144 |              17.6 |            ~21.0 |
| `migrate-program-4` | `issue-2680/*`, `issue-268[2-9]/*`, feature-issue dirs |   127 |              16.5 |            ~19.9 |

- **Exact parity.** Both the former three-shard and new four-shard globs expand
  to the same 494 real-stack files with zero duplicates and zero omissions
  (baseline across those six runs: 9,310 passed and 475 skipped cases across 494
  files).
- **Shard 4 placement.** Moving the growing feature-issue directories off
  `migrate-program-2` onto `migrate-program-4` balances all four shards within
  about a minute; the 0.4-minute lead over shard 1 is within run-to-run noise,
  so rebalance again if new feature suites push shard 4 ahead.
- **Cost.** One more Postgres runner per merge-queue group and `develop` push,
  repeating about 3.4 minutes of setup and import overhead, in exchange for
  cutting roughly 6 to 10 minutes off the queue critical path.
- **Rejected: five shards.** Dividing 68.4 test minutes by five gives about
  13.7 test minutes (roughly 17.1 minutes total with setup and imports), which
  saves little or nothing on wall time while the mail jobs take 19 to 20
  minutes.

#### Six isolated databases, 26 December 2026

The 14 latest successful CI Integration merge groups created by 05:00 UTC
([first](https://github.com/Asymmetric-al/core/actions/runs/51889041834),
[last](https://github.com/Asymmetric-al/core/actions/runs/51898266807)) ran four
program jobs. The slowest job per group took a median 20:24, including setup
and cleanup, excluding runner wait. The gate finished a median 24:38 after
workflow creation.

Replay each group's Vitest file times with the [new assignments](../../../docs/ci.md#parallel-database-jobs).
Divide the rest of that group's Vitest time evenly among its timed files and
charge each job the group's mean time outside Vitest (2:36 overall). This
preserves measured test work while accounting for repeated setup. All 56 logs
together cover 512 timed files. The opt-in bulk receipt resend benchmark
stays assigned even though it has no CI timing. Bash expands both layouts to
the same 513 files at the time of measurement, each exactly once.

| Program jobs     | Median slowest job | Mean total runner time per group | Program slots for three groups |
| ---------------- | -----------------: | -------------------------------: | -----------------------------: |
| Four, measured   |              20:24 |                            70:57 |                             12 |
| Six, projected   |              13:08 |                            76:08 |                             18 |
| Eight, projected |              11:28 |                            81:20 |                             24 |

The model uses 74, 119, 91, 85, 83 and 61 files, with projected mean
durations of 12:47, 12:41, 12:38, 12:54, 12:35 and 12:33. The split keeps
whole directories together except for issue 2681. Its last filename character
before `.realstack` spreads the many `wp8` files across jobs. Each job still
seeds a separate database and runs files serially. The gate checks every
result in order and fails on anything other than success.

The imports list suite from #3924 brought shard 3 to 92 files. The create
person suite from #3930 brought shard 1 to 75. Both layouts cover the same
515 program files. The projections above use the original timing sample.

Eight would save another 1:40 on program jobs but take six more of the 60
shared slots across three groups. The last other smoke-gate prerequisite
already finished a median 20:49 after workflow creation, including runner
wait. The separate mail checks also take about 19 to 20 minutes. Six leaves
more capacity for those jobs. Runner contention and new file timings can
change the result. Check the gate and runner wait after rollout.

### 13. Web Studio's browser tests before the queue (AL-3618)

From 11 to 25 December 2026, 36 of about 43 red CI Integration runs on
`develop` came from two pull requests, #3371 and #3731. Each broke one of the
two Web Studio steps of `test-e2e`, which ran for the first time after the
merge, and `develop` stayed red until a repair landed.

- **The pull request runs the two steps, the queue does not.** They take 16 to
  20 minutes on `develop`, and the tenant step has no retries. In the queue
  every group would wait for them and a flake would restart the groups behind.
  On the pull request only its author waits.
- **A list of files decides.** `scripts/verify/cms-browser-scope.mjs` came from
  the imports of the specs and of Web Studio and from the files of the two pull
  requests. 32 of the 200 merges up to 25 December change a file on it, 16%.
  The four folders and the specs alone select 26, which includes both pull
  requests; the rest are helpers, seeds and what starts the servers.
- **What the list leaves out.** The proxy, tenant and session code would add 6
  of the 200, `next.config.ts` 2, `bun.lock` 3 and `ci-integration.yml` 25. A
  break through one of them is still found on `develop`.
- **The steps are copies.** GitHub offers no way to share steps between two
  jobs except an action, and the rule for required checks reads only one local
  action, the database setup, which the job uses. A test compares every copied
  step, the services and the environment with `test-e2e`, so an edit to one
  alone fails.
- **The order stays.** The tenant step counts on the CMS step to have compiled
  Web Studio's views. The job starts no other browser step first, so the CMS
  step meets cold servers; it has the retries that allow for that, and needed
  none in the job's first run.
- **`queue-proof` asks again.** On 23 December run 51410820523 failed although
  all four queue runs were green: GitHub answered with an empty list 13 seconds
  after the last one finished, and the three full workflows ran for nothing. A
  missing result is now asked for up to five times over a minute. A failed read
  counts as a missing result, because one API error on a green commit would
  start the same three workflows. Five failed reads end as unproven.
- **`windows-toolchain.yml` follows its imports.** Its paths left out
  `scripts/lib/**` and twelve other files that the hooks, the checks and the
  configurations load. A test now walks those imports.

## Risks and trade-offs

- Billed minutes for `test-unit` rise by about 3 to 5 per run (§2), because
  each shard repeats setup; wall time falls by more than half.
- Shards hold equal file counts, not equal durations. A slow file lands where
  its path hash puts it, so one shard can run longer than the others; the
  model allows for today's slowest file (`supabase-migrations`, 55 to 84 s),
  and the first runs show the real spread.
- The runner imports `parseCLI` from `vitest/node`. A Vitest upgrade that
  drops or changes it breaks `test:unit` loudly, never silently, and the
  runner tests check the selection through Vitest itself.
- The matrix semantics (`needs.test-unit.result`, `fail-fast`) and
  the shard timings are GitHub behaviour this branch cannot run locally; the
  first pull-request run confirms them.
- `test-e2e-smoke` runs even when `migrate` fails, spending free runner time
  for the same red gate.
- `instant-nav` adds about 2.5 runner-minutes to qualifying develop pull
  requests, off the required path. Its staff idle limit half (AL-2671, §7)
  adds the setup and the spec's step to pull requests that can affect the
  spec, also off the required path; the step took 104-131 s on a 20-core
  workstation and its hosted-runner time is not yet measured.
- The local preflight stops running acceptance tests until the pre-push
  workstream adds its own stage.

## Rollback

Revert the commits. No data, schema, credential, branch-protection or
deployment state changes.
