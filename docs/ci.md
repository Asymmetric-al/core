# CI Reference

During the development pilot, use the [delivery runbook](delivery-pilot.md)
to coordinate submissions and investigate cancelled checks. Its results do
not replace a required check or the independent review.

## Overview

Two workflow files run on every PR base, including internal stacked branches,
on every push to `production`, and on the GitHub merge queue's
`merge_group` event (`checks_requested`, no branch filter). A push to
`develop` runs only the second of them (see
[After a commit lands](#after-a-commit-lands)):

| Workflow          | File                                   | Branches                                                       | Jobs                                                                                                                                                               | Target time                                                                              |
| ----------------- | -------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Fast checks       | `.github/workflows/ci.yml`             | all PR bases; pushes on `production`; `merge_group`            | `format`, `integrity`, `lint`, `typecheck`, `build`, `affected-tests`, `affected-database`, `affected-cms`, `test-unit` (6 shards), `acceptance-tests` → `ci-gate` | ~5 min on a pull request, ~12 min when it changes Web Studio; ~13 min in the merge queue |
| Integration + E2E | `.github/workflows/ci-integration.yml` | all PR bases; pushes on `develop`, `production`; `merge_group` | `migrate → smoke`; `test-e2e-smoke → test-e2e + test-e2e-cms` (8 shards) `+ test-e2e-data-tools` (7 shards); `instant-nav`; `tenant-address-production`            | ~5–25 min                                                                                |

The local operator MFA and auth-mail jobs exercise real authentication against local Supabase. Domain and session tests cover website-only admission and refusal of signed-in routes on organization names. CI cannot attest to the assigned domains, surface mappings, key presence or response headers of a hosted environment. The release operator records those checks against the actual release. See [Release 11 domain preflight and read-back](ops/release-job.md#release-11-domain-preflight-and-read-back).

A further workflow, `.github/workflows/oracles.yml`, runs on pull requests,
on pushes to `develop`, on manual dispatch and weekly. It
does not run on a push to `production`. It is advisory: no required check waits for it (see
[Oracles workflow](#oracles-workflow-oraclesyml)).

### Where the long tests run

Each change runs the long tests once before it merges, in the merge queue, on
the commit that lands (AL-3450). The push to `develop` does not start
`ci.yml`, `local-supabase.yml` or `api-contract.yml` on that commit again
(AL-3537).

| Event                                                      | Fast checks | Long tests                                           |
| ---------------------------------------------------------- | ----------- | ---------------------------------------------------- |
| Same-repository pull request, any base except `production` | run         | skipped                                              |
| Merge queue (`merge_group`)                                | run         | run (the extended browser jobs skip)                 |
| Push to `develop`                                          | not run     | only `ci-integration.yml`, with all 3 browser jobs   |
| Push to `production`, manual dispatch                      | run         | run                                                  |
| Pull request into `production`                             | run         | run                                                  |
| Fork pull request                                          | run         | not deferred: required jobs fail at their first step |

The fast checks are `format`, `integrity`, `lint`, `typecheck`, the build a
change calls for and, only on the pull requests that leave the long tests to
the queue, [`affected-tests`](#affected-tests) and, for a change to the
database, [`affected-database`](#affected-database), and for a change to Web Studio,
[`affected-cms`](#affected-cms). The long tests are `test-unit`, `acceptance-tests`, every
job of `ci-integration.yml` except `instant-nav` and the production-only
`tenant-address-production` and `e2e-gate`, `api-contract`, and every job of `local-supabase.yml`.

GitHub counts a job that its own `if:` skips as a passing required check, so
the pull request can join the queue. The merge queue asks for the same eight
contexts on its own commit, where the jobs do run. The triggers stay
unfiltered: a workflow that a trigger filter leaves out never reports, and the
pull request would wait for it. `ci-gate` accepts the skip only when
`compilation-plan` reports `tests-deferred=true`, both `test-unit` and
`acceptance-tests` were skipped, and `affected-tests` succeeded. It accepts a
skipped `affected-database` or `affected-cms` only when the plan said that
check was not needed. `tests/unit/workflows/tests-once-in-merge-queue.test.ts` and
`tests/unit/workflows/required-ci-checks.test.ts` hold these rules.

The queue is now the only place these tests block a merge. Before anyone turns
it off, the push triggers for `develop` go back first, then the tests go back
on pull requests: see
[Live required checks](#live-required-checks) ("Turn the queue off").

A pull request is therefore not proof that the whole suites pass. Run the
tests your change calls for before you queue it, because a failed entry leaves
the queue and restarts the entries behind it. To run the long tests on a
branch first, dispatch the workflow on it:
`gh workflow run ci.yml --ref <branch>` (or `ci-integration.yml`,
`local-supabase.yml`, `api-contract.yml`).

### After a commit lands

A push to `develop` starts four workflows: `ci-integration.yml`, the only one
that runs `test-e2e`, `test-e2e-cms` and `test-e2e-data-tools` there, `oracles.yml`, `develop-alert.yml` (below), and
`.github/workflows/develop-landed.yml`. The last has two jobs. Neither is a
required check.

- `shadscan-report` updates the Shadscan tracking issue, which only a push to
  `develop` does. When pushes follow each other closely, a newer push replaces
  a report that is still waiting, never one that is running.
- `queue-proof` reads the jobs of the merge queue's runs on the pushed commit.
  It passes when all eight required checks succeeded there. GitHub can list a
  run some seconds after it finished, and a read can fail, so when a check is
  missing it asks again, up to four more times 15 seconds apart. A failed read
  proves nothing. If a check is still missing, failed or skipped after the last
  try, it starts `ci.yml`, `local-supabase.yml` and `api-contract.yml` on
  `develop` and fails.
  `ci-integration.yml` has already started on the push. It waits for no other
  push, so every landed commit gets its own result.

A red `queue-proof` means that a commit reached `develop` without the queue's
proof. Read the three runs it started and find out how the commit got there.
Two limits:

- A manual run of `ci.yml` has no earlier commit to compare with, so four of
  its checks compare `develop` with itself and find nothing. Check out the
  commit that landed and run them against the commit before the push:
  `bun run verify:migration-expand-only -- --base <sha>`, and the same option
  on `verify:comments`, `verify:ui-suppressions` and
  `verify:service-role-clients`.
- If two pushes in a row lack the proof, the newer one's `ci.yml` and
  `api-contract.yml` runs replace the earlier one's when those are still
  waiting. The newer commit contains the earlier one, so its tests cover both,
  and each push keeps its own red `queue-proof`.

A failure on `develop` reaches a person through one GitHub issue, "Checks
failing on develop". GitHub emails only whoever started a run, and the merge
queue's bot starts these. `.github/workflows/develop-alert.yml` looks for runs
that a push, a schedule or a manual start put on `develop` and that failed or
could not start. It looks at each landing, and on an hourly timer that GitHub
starts hours late or not at all in this repository. So a failure is reported at
the first landing or timer start after the failed run ends, if that is within
three days. Close the issue when `develop` is green: the alert never closes it,
because a rare failure needs a person to look. GitHub also calls a run
cancelled when a job reached its time limit, so the alert lists each cancelled
run that had started a job, even one that a person stopped. It is silent about
a run that a newer run replaced while it waited.

`scripts/ci/develop-alert.mjs` decides what a person hears (AL-3618):

- **Something new** opens or reopens the issue and adds one comment that
  mentions the owner. It names each failed run, its failed jobs and the failed
  step in each. A failure is one step of one job of one workflow, and how it
  ended: a step that was cancelled does not hide its first real failure. One
  new failure is enough, also when an old one is in the same run; the comment
  marks the old one "reported before".
- **A repeat** notifies nobody. The run is counted in the comment that last
  reported the failure, with a link to the run it counted last. A rerun that
  fails in the same step is a repeat too.
- **A failure is new again** when its step passed in a `develop` run that
  started in between, when a person closed the issue since, or 24 hours after
  the start of the run that was last reported for it. A skipped job or step is
  not a pass.
- **A gate is left out** when a job it judges failed in the same run. The
  script knows a gate by its failed step, which reads `needs.<job>.result` in
  the workflow file, so there is no list to keep. Write it in that form, in
  the step's `run` or `env`: `tests/unit/workflows/develop-alert.test.ts` walks
  every workflow and fails on a gate that the script would not recognise.
- **Anything the script cannot read or tell counts as new.** A run whose jobs
  GitHub does not return is listed by its name, commit and link alone, and so
  is one that failed without a failed job.

It compares jobs and steps, not tests: another browser test that fails in the
same step counts as a repeat, for a day at most. What it remembers is in a
hidden line of its own comments, so do not edit those comments by hand. A
comment that lost the line only makes the next failure notify again.

`ci.yml`, `local-supabase.yml` and `api-contract.yml` have no `develop` push
trigger, rather than jobs that skip there, because GitHub counts a skipped job
as a pass: on a release pull request, which shares its commit with `develop`,
it could hide a failed check.
`tests/unit/workflows/develop-landed.test.ts` runs the proof against a
stand-in GitHub and fails when its list differs from the eight required
checks, when a workflow that no longer runs on the push is not started, or
when the proof has to wait for another push.

Current workflow semantics:

- `ci.yml` is the always-on correctness gate for all PRs, including automation-created stacked PRs. `compilation-plan` selects affected apps only for dependency/build-configuration changes on PRs to `develop`; ordinary source/docs changes skip compilation. Missing diff context, production PRs/pushes, other PR bases, and explicit manual CI request full compilation.
- `compilation-plan` and `ci-gate` check out only the policy script's directories (`scripts/verify`, `scripts/lib` and `packages/env/src`) and the files Git includes above them. Planning still fetches full history. Its name-only diff reads the trees of both commits, including paths outside the sparse checkout. If the policy gains an import elsewhere, update both checkouts and the isolated policy test.
- In the merge queue, `compilation-plan` first runs `scripts/verify/review-gate.mjs`. It fails, and so does `ci-gate`, when no AI review finished on the exact head, a review thread is open, or a review bot's thread has no reply. On every other event the step does nothing. The rule and the way past a failed Codex review are in `docs/ai/rules/review-bots.md`.
- A push to `develop` does not run `ci.yml`, compiles nothing and triggers no Vercel deployment. Superseded PR runs are canceled; production push runs are not canceled.
- `ci-gate` accepts `build: skipped` only after a successful plan explicitly requests no build and all correctness prerequisites pass. A failed/canceled requested build or failed plan still blocks merging.
- `acceptance-tests` runs `bun run test:acceptance` on a GitHub-hosted runner, with no `needs`. It is skipped only on a pull request that leaves the long tests to the merge queue; on every other event `ci-gate` fails unless it succeeded. It is the only job in `ci.yml` that runs `tests/unit/acceptance/`: `bun run test:unit` excludes that directory unless it is given test filters, in which case Vitest's own filter matching decides which files run. The database jobs also run the real-database acceptance files. After the acceptance suite the same job runs `bun run test:oracles`, the laws of the behavior oracles with the repository's fixed seed, as a second unconditional step.
- `test-unit` runs every non-acceptance unit test on each event that runs the long tests (fork PRs are excluded), across parallel matrix shards that start when `lint` and `typecheck` succeed. In the merge queue the first red shard cancels the others; on every other event each shard finishes. Nothing is skipped by what a PR changes; sharding only cuts wall time. `ci-gate` reads the matrix result, which is `success` only when every shard succeeded.
- `instant-nav` compiles donor and Mission Control for production PRs/pushes and explicit manual integration QA. On same-repository PRs into `develop` it compiles donor only when the change can affect donor or the `instant()` guards, and Mission Control only when it can affect Mission Control, an app's proxy or the shared session code the staff idle limit spec guards. On `develop` it is a visible, non-required check that no gate needs; on `production`, `e2e-gate` requires it. The required migration and smoke checks are long tests, so a same-repository pull request into `develop` leaves them to the merge queue.
- Explicit `qa:smoke` previews compile on the standard GitHub runner, then use `vercel deploy --prebuilt --target=preview`; Vercel does not compile the source again. Preview serving and fixed subscription costs still apply.
- `ci-integration.yml` runs on all PR bases. Pushes still run only on `develop` and `production`.
- `api-contract.yml` runs on all PR bases with no path filter and on `merge_group`. Its one job, `api-contract`, is a required check on `develop` in its own right, not through a gate; see [API Contract workflow](#api-contract-workflow-api-contractyml).
- `local-supabase.yml` runs on all PR bases with no path filter and on `merge_group`. `local-supabase`, `local-supabase-auth-mail-a` and `local-supabase-auth-mail-b` are required checks on `develop`. The first two run their own tests. `local-supabase-auth-mail-b` gates the five mail jobs `local-supabase-auth-mail-b-1` through `local-supabase-auth-mail-b-5` and the giving journey `local-supabase-journey`. See [Local Supabase stack workflow](#local-supabase-stack-workflow-local-supabaseyml).
- `shadscan-report` calls the reusable `.github/workflows/shadscan.yml`, which runs the locked workspace Shadscan audit once on the submitted head commit, uploads the raw report and its JSON summary from a read-only job, then publishes advisory scores from a separate job. It is not required: `ci-gate` does not need it, and no score, finding or scan failure blocks a merge. See [Shadscan](guides/development/shadscan.md) for reading and triaging the report.
- `e2e-smoke-gate` needs all eight database jobs, `smoke`, and `test-e2e-smoke` and passes
  only when all ten succeeded. `integration-gate` summarizes `migrate`,
  `smoke`, and that gate. A skipped need never passes either gate (fail closed). Both gates are skipped with the long tests on a pull request that leaves them to the merge queue.
  On failure each gate logs one `Root cause: <job> (<result>)` line naming the
  first non-success need in dependency order, so an upstream `migrate` or
  `smoke` failure is not reported as an E2E failure. See § Branch protection
  for the dated live required-context inventory.
- Every event that runs the extended browser jobs, production PRs and pushes included, uses
  the hermetic placeholder Supabase datasource (`example.supabase.co`,
  zero-config bypass, `ASYM_E2E_REQUIRE_HERMETIC_SUPABASE=1`) and the job's
  seeded local Postgres database with no hosted secrets. No event sets
  `continue-on-error`, and production PRs and pushes keep `e2e-gate`. No
  `ci-integration.yml` end-to-end job runs against a hosted database. The label-gated preview smoke of `qa-smoke-preview-deploy.yml` is
  the one end-to-end run that does (the disposable `preview` project), and it
  never runs for a `production` pull request or push.
- `test-e2e`, `test-e2e-cms` and `test-e2e-data-tools` run side by side after `test-e2e-smoke`.
  They skip the merge queue and pull requests into `develop`. Each job can
  fail the push to `develop` after a merge. On production pull requests and
  pushes, `e2e-gate` requires all three and `instant-nav` to succeed.
  The production gate itself skips merge groups. Required checks `ci-gate`,
  `migrate`, `smoke`, and `e2e-smoke-gate` still run and report on
  merge-group commits; `e2e-smoke-gate` still needs all eight database jobs, `smoke`, and
  `test-e2e-smoke` to succeed (fails closed). The required `api-contract`
  check and the three required `local-supabase*` checks, each from its own
  workflow, also run and report there.
- The canonical repository has no `main` branch. Legacy deny-only configuration
  may still mention it.

Production deployment is not a Git deployment. A push to `production` starts
`.github/workflows/release.yml`, which migrates, gates and records the
migration heads, then stages, health-checks and promotes each affected app; see
[Release workflow](#release-workflow-releaseyml).

The exact live required-check sets are recorded only in § Branch protection.

### A stalled checkout

`actions/checkout` tries a failed fetch three times, but it waits without
end for one that is only slow. A checkout with the full history normally takes
under a minute. Between 25 and 29 December 2026 some took 19 to 50 minutes,
until the job reached its time limit: seven runs on `develop` and in the merge
queue, and one pull request (AL-3618). The log shows `git fetch` running with
no output, so it does not show whether the server or the download was slow.

Each job that fetches the full history therefore sets
`GIT_HTTP_LOW_SPEED_LIMIT` and `GIT_HTTP_LOW_SPEED_TIME`. Git ends a transfer
that stays below 1 MB/s for two minutes, and the action tries again on a new
connection. When all three attempts are that slow, the job fails within about
seven minutes, or at its own time limit, and the log names the reason.

The `migrate` jobs do not set them and can still stall, because
`tests/unit/helpers/workflow-yaml.ts` pins the names their environment may
hold. Neither does `affected-database`, which must prepare its database with
the same steps. `release.yml` does not set them either.
`tests/unit/workflows/stalled-checkout.test.ts` finds the jobs by their
checkout and fails when another one leaves the limits out.

### Bun toolchain

- **Pinned version:** root `package.json` `packageManager` and `.bun-version` (currently `bun@1.5.0`, stable only — never canary).
- **Runtime vs package manager:** Bun is the install/script runner. Next.js apps still execute on Node.js (Vercel project `nodeVersion` is `24.x`; GitHub Actions pins Node `24.22.3`). Do not pass `bun --bun`, and do not set `bunVersion` in `apps/*/vercel.json`.
- **Vercel Functions Bun 1.4 is a separate runtime:** [Vercel's Bun 1.4 changelog](https://vercel.com/changelog/bun-1-4-is-now-available-in-vercel-functions) documents opting **Functions and Middleware** onto Bun via `"bunVersion": "1.4.x"`. That is not how you pin the package manager. `"1.x"` still selects Bun 1.3.14 on Functions. Next.js on the Bun runtime also requires `bun run --bun next dev|build` ([runtime docs](https://vercel.com/docs/functions/runtimes/bun)). Core stays on the Node path (`next dev` / `next build` / `next start`) because Payload, Stripe, Supabase SSR, and eve-runtime are validated there; Vercel treats the Bun Functions runtime as an explicit breaking-change opt-in.
- **Vercel install vs GitHub install:** App `installCommand` is `bunx bun@1.5.0 install --cwd ../.. --frozen-lockfile` (workspace root, pinned package manager, frozen lockfile), following [Vercel's documented build pin](https://vercel.com/kb/guide/how-to-pin-a-specific-bun-version-for-vercel-builds). Preview deployment `dpl_8p7c7tAFVzvdLZY5t4FB8NuTxdCx` proved that the build image's Bun 1.3.14 cannot install the current lockfile without drift. Each product app also pins the build runner with `cd ../.. && bunx bun@1.5.0 run build:<app>`. Functions remain on Node. GitHub Actions keeps `bun ci --no-cache --backend=copyfile` for the portable file-copy backend. Corepack does **not** pin Bun (it is for pnpm/Yarn).
- **GitHub Actions:** `ci.yml`, `ci-integration.yml`, and `qa-smoke-preview-deploy.yml` set `env.BUN_VERSION` to that exact version; every first-party `oven-sh/setup-bun` step is pinned to the reviewed `v2.2.0` commit and uses `bun-version: ${{ env.BUN_VERSION }}`.
- **Workflow pin verification:** `verify:bun-version` parses workflow YAML with Bun's built-in parser, so it also works before dependencies are installed. It checks the migration composite and each setup step's own `with.bun-version` and the workflow/job/step environment in scope; comments, run-script text, unrelated inputs, and another job's environment cannot satisfy the pin contract. Quoted scalars and YAML aliases remain supported.
- **Live runtime verification:** `verify:vercel-build-controls` reads all three Vercel projects and requires `nodeVersion: "24.x"` with `bunVersion` absent or `null`. Any explicit Bun runtime value fails, even if source-controlled `vercel.json` files still select Node. This verifier only reads project settings.
- **Install in CI:** `bun ci --no-cache --backend=copyfile` (frozen lockfile install with Bun's portable file-copy backend). Do not use `bun install --frozen-lockfile` in workflows unless a future Bun release documents a regression.
- **Lockfile format:** `bun.lock` remains `"lockfileVersion": 1` with `"configVersion": 1` (isolated linker). Bun 1.4 writes lockfileVersion 2 for _new_ lockfiles, but does not bump an existing v1 file on re-save ([oven-sh/bun#31602](https://github.com/oven-sh/bun/pull/31602)). Do not regenerate `bun.lock` just to pick up v2, and do not run `bun install --save-text-lockfile` — that rewrite can retarget nested resolutions without a manifest change. Core preserves the qualified v1 dependency graph until a separate lockfile-format migration is verified. `bun run verify:bun-lock-drift` fails closed on any `lockfileVersion` other than `0` or `1` and tells operators to keep or restore that ceiling — not to run `bun install`, which on Bun 1.4 can rewrite a v1 lock to v2. If a future install rewrites `bun.lock` to lockfileVersion 2 or 3, copy the tree (do not rewrite the committed lock in place) and require both of these to pass on the installed turbo before accepting that lock:

```sh
bunx --no-install turbo prune @asym/donor --docker
(cd out/json && bun install --frozen-lockfile)
```

`verify:bun-lock-drift` still rejects versions above 1 and does not replace this parser check.

- **Lockfile drift:** a frozen-lockfile install does **not** notice when a `package.json` dependency is missing from `bun.lock`'s `workspaces` map — commit `ea9a7673` added a root dependency without the regenerated lockfile and CI stayed green, while every contributor's next plain `bun install` silently rewrote `bun.lock`. `bun run verify:bun-lock-drift` compares the two files directly and is the check that catches this; it is a pure file read, so it needs no install and no network.
- **Turbo cache keys** in `ci.yml` include `bun-${{ env.BUN_VERSION }}` so cache restores do not cross Bun upgrades.
- **Local parity:** check `bun --version` and `node --version` before installation. Run `bun run verify:runtime` through Bun so the verifier can compare the initiating Bun executable with the version on the child process's path. Check workflow pins with `bun run verify:bun-version`. That command also fails if a first-party `.github/workflows/*.{yml,yaml}` `BUN_VERSION` or `oven-sh/setup-bun` pin disagrees with `packageManager`. Reproducible install from a clean tree is `bun ci`. GitHub Actions uses `bun ci --no-cache --backend=copyfile` so Linux runners use Bun's portable install backend for vendored `file:` tarballs.

## Local CI parity and the pre-push gate

The local preflight has two profiles in one script
(`scripts/verify/ci-preflight.mjs`):

| Command                                     | Profile                         | Who runs it                                                                                           |
| ------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bun run ci:preflight -- --fast`            | fast                            | `.husky/pre-push` on every push that does not target `production` (do not run it before one)          |
| `bun run ci:preflight`                      | full                            | The Samson workflow's publish step (`ASYM_PRE_PUSH_PROFILE=full`); you, on a machine you do not share |
| `bun run ci:preflight -- --full`            | full, every app compiled        | The release command and any authorized push to `production`                                           |
| `bun run ci:preflight -- [--fast] --only X` | one stage of the chosen profile | You, to repeat one stage alone (a failed stage prints its own re-run command)                         |

### Review the installed SQL after a migration replay

A later migration can replace part of a function defined in an earlier one.
To see the result, point `DATABASE_URL` at an empty local database prepared
as for the migration job. Give each successful replay its own new directory
outside the checkout. Its parent must already exist.

```sh
MIGRATION_ROUTINE_REPORT_DIR="$HOME/core-routines-before" node scripts/verify/supabase-migrations.mjs --hosted-defaults
```

Repeat on the candidate revision with another empty local database, the same
PostgreSQL version and options, and `$HOME/core-routines-after`. Compare the
two directories with `git diff --no-index -- "$HOME/core-routines-before" "$HOME/core-routines-after"`.
An exit code of 1 means the files differ. Review changes in the definitions,
owners and grants. Each filename includes a digest of the schema-qualified
name and argument types, so overloads stay separate even when the database
assigns different object IDs. The report covers functions and procedures in
the schemas used by the release fingerprint and excludes extension members.
It reads the catalog after the replay checks and before the demo seed and
Payload migrations. Discard a report if the verifier exits unsuccessfully.

Keep the files private. They contain the installed SQL for review only.
Make changes through migrations. The report neither replaces the release
fingerprint nor establishes which versions are in use on a hosted project.

### Measure the verification workflow

Run `python3 scripts/ci/plan-measures.py --since YYYY-MM-DD --runs 120` in a current checkout with Git and an authenticated GitHub CLI. It reads first-attempt PR gate results, opening-to-merge time, job start delays, completed browser rounds and catch-up merges. `--runs` sizes the job sample. Supply `--evidence-dir PATH` to also count builder handoffs in `handoffs/*.md` and recorded push waits in `tmp/push-logs/`, `tmp/pr*/` or `logs/`. Missing observations are reported separately. Git catch-up replays use temporary objects; only counts are printed.

### Local checks before a handback

The merge queue runs every unit and acceptance test, the
database jobs, the browser smoke, the local Supabase jobs and the API contract
check once, before the change lands. The pull request itself runs only the fast
checks, the build of the apps a change calls for (every app on a pull
request into `production`) and the unit tests that name a changed file
([`affected-tests`](#affected-tests)), and for a change to the database a short
set of database suites ([`affected-database`](#affected-database)), and for a
change to Web Studio its browser specs ([`affected-cms`](#affected-cms)). So a
handback or a push needs the checks the change itself calls for: no other
browser spec, and no other database suite, runs again before the queue. The rule and its six items are in
`docs/ai/rules/general.md` (CI gate). Two of the items are searches.

**Every test file that names a file the branch changed.** A helper changed
without the unit test that names it was the miss this rule comes from. One
command finds those test files, and with `--run` runs the ones the root
Vitest configuration includes:

```bash
node scripts/verify/tests-naming-changes.mjs        # prints the test files
node scripts/verify/tests-naming-changes.mjs --run  # prints them, runs the root Vitest ones and the oracle files
```

An oracle file (`<workspace>/tests/oracles/<name>.oracle.ts`) is searched as a
test file is. It names the code it owns in its `owns` list and its import, so
a change to that code prints the oracle file and, on standard error, the
command that runs it (`bun run test:oracles <workspace>`); `--run` runs that
command after the root Vitest files.

It takes the changed files from the commits since `origin/develop`, the
uncommitted edits and the untracked files (`--base <ref>` names another base;
`-- <file>...` searches for the files you name instead). It prints every test
file that names one of them and every test file the branch itself changed, and
on standard error the count for each changed file. A file is named:

- by as much of the end of its path as tells it apart from every other file:
  `release-blockers` for `scripts/release/release-blockers.mjs`,
  `admin/package.json` for `apps/admin/package.json`,
  `admin/app/api/sign-in/route` for that route. A code file is found with or
  without its extension, since imports drop it. A name never matches inside
  a longer one (`route` finds neither `router` nor `route.test`), never where
  the path goes on after it (`admin/users` is not `admin/users/42`), and only
  where the folders written before it are the file's own: `admin/users` of
  `packages/api/src/admin/users.ts` is found in `../api/src/admin/users` and
  not in the address `auth/v1/admin/users`;
- an `index` file also by its folder, as an import of the folder reads:
  `admin/crm/notes` for `packages/api/src/admin/crm/notes/index.ts`;
- a file in a workspace package also by the package's own alias, read from
  the package's manifest (its name and `exports`): `@asym/lib/utils` for
  `packages/lib/utils.ts`, `@asym/api/money` for
  `packages/api/src/money/index.ts`. No list of aliases is kept in the script;
- by its bare name only in the test files of its own folder and below, where
  an import reads `./route`;
- never by one plain word alone: `production.mjs` is searched with its
  extension, with its folder (`release/production`) or beside it. A root file
  whose name other files share (`AGENTS.md`, `README.md`) is found only where
  the root file is meant, and a root dot-file (`.npmrc`) by its whole name;
- a manifest (`package.json` anywhere, `bun.lock`, `turbo.json`) always prints
  its guards: `bun-lock-drift.test.ts`, `ci-build-policy.test.ts` and
  `vercel-ignore-build.test.ts`. A root manifest is not searched by its name,
  which more than a thousand test files hold. For the root `package.json`
  each script you changed is searched by its name: a name with a colon or a
  hyphen (`verify:comments`) wherever it stands, a plain one (`check`) where
  a test runs it (`bun run check`) or reads it as a property
  (`scripts.check`, `scripts["check"]`). The base tells which scripts
  changed, so the search refuses a base it cannot read. For a dependency or a
  setting, search yourself
  (`git grep -l -F -e '"globalEnv"' -- 'tests/**/*.test.ts'`).

A changed JavaScript or TypeScript source file under `apps/` or `packages/`
also prints the tests in `SOURCE_GUARDS`, which scan that source, or pin a part
of it, without naming the file. The principal resolver contract also scans
`.ts`, `.tsx`, `.mts`, `.js` and `.mjs` files elsewhere in the repository,
including scripts and tooling. Its import scan excludes `tests/` and
`*.test.*` files. A changed TypeScript file under `tests/e2e`
prints those in `BROWSER_SPEC_GUARDS`, which scan every browser spec. A changed
file under `.github/`, `apps/`, `packages/`, `scripts/` or `tests/` prints
those in `REPOSITORY_GUARDS`, which scan scripts, tests and workflows beside
that source. A changed file that Payload's generated files are made from (the
paths in `WEB_STUDIO_INPUTS`, and Web Studio's code and migration snapshots in
`WEB_STUDIO_SOURCE`) prints those in `WEB_STUDIO_GUARDS`, which make these files
again and compare them (AL-1343). Add a new test of any of these kinds to its
list.

`--run` passes the files of the root Vitest configuration to Vitest, started
as `node` with Vitest's own entry file and no shell, so a path with a space
arrives whole. It starts nothing when there are none: a bare
`bunx vitest run` is the whole suite, so never build that command from an
empty list. It prints every other file it found (a browser spec, a test with
a runner of its own) under "not run here" and does not run it: run each of
those with its own runner, a browser spec as the next search shows. The
search cannot see a path that a test builds piece by piece
(`join("scripts", "release", name)`) or a folder a test outside
these lists reads whole; the pins, item 4 of the rule, cover those.

**The browser spec that drives a screen you changed.** A browser spec names
routes and words on the screen, not source files, so the search above does not
find it. When the change touches a page, a route or a component a person sees:

```bash
# 1. the specs that drive it: search by the route, by the words on the screen
#    you changed, by a test id. A helper under tests/e2e may hold the route or
#    the words for its specs: when a helper matches, find the specs that use
#    it with
#    node scripts/verify/tests-naming-changes.mjs -- tests/e2e/helpers/<file>
git grep -l -e '/web-studio' -e 'Publish changes' -- tests/e2e
# 2. the script that runs a spec: a script that lists the file, or the tag in
#    the spec's titles (@cms runs under test:e2e:cms)
git grep -n 'cms-web-studio-tenant.spec' -- package.json 'playwright*.config.ts'
# 3. the CI step that runs that script, with the servers and variables it sets
git grep -n 'test:e2e:web-studio-tenant' -- .github/workflows
```

Use the owning CI script’s runner, project, workers and filters. The Support Hub spec is one file of `test:e2e:smoke`; run `node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test tests/e2e/support-hub.smoke.spec.ts --project=chromium --workers=1` for the Support Hub route. Run the spec on servers started the way its CI step starts
them (`tests/e2e/README.md`; `docs/ai/rules/testing.md`, "Working in parallel
checkouts"). Run the spec files that drive what you changed, not the whole
browser suite, and say in the handback which you ran. The extended browser jobs
(`test-e2e`, `test-e2e-cms` and `test-e2e-data-tools`) run after a merge into `develop`. A pull request
that touches Web Studio runs its browser steps early in
[`affected-cms`](#affected-cms). Run other affected specs locally before handback.

### Full profile

`bun run ci:preflight` mirrors the blocking GitHub checks in the stage order
below and prints `==> PASS ci:preflight` only when every stage passed.
Its build stage is conditional under the same
development policy as `.github/workflows/ci.yml`; app-specific build inputs
select `build:<app>`. Use `bun run ci:preflight -- --full` for a complete
QA/release checkpoint. The release command and any authorized
production-targeting push always select full mode:

1. `verify:runtime` (the pinned Bun and a supported Node in the current shell, using `node scripts/verify/bun-version.mjs --runtime`)
2. `format:check`
3. `skills:verify`
4. `verify:phase25-spec`
5. `verify:phase27-spec`
6. `verify:phase28-spec`
7. `openspec:validate`
8. `verify:openspec-deltas` (includes `verify:phase24-authority`)
9. `verify:oracles` (every oracle law cites accepted text that still holds its quoted clause; companions and gap ledgers are well formed)
10. `verify:down-sql-ownership`
11. `verify:migration-expand-only`
12. `verify:migration-file-rules` (each migration newer than its cut-off that runs its own transaction carries the runbook's "Recovery." paragraph, and each bounds its lock waits with a `lock_timeout` of at most five seconds)
13. `verify:supabase-client-inventory` (stateless full scan verifying every Supabase client factory, wrapper, call site and tracked read assertion against the four client-typing invariants)
14. `verify:module-mocks` (design L6; what it reads and refuses, with the lint rule and the `verify:eslint` refusal beside it, is under the [`integrity` job](#integrity))
15. `verify:typescript-programs` compares native compiler membership with `tooling/quality/program-inventory.json`. Every tracked config and file must be accounted for. Each uncompiled scope records exact paths so even an equal-count replacement requires review. Active central tests have one checked root each. It also fails for a tracked test file that no runner collects, and for a test that [every CI run skips](ai/rules/testing.md#a-test-that-every-ci-run-skips). The [integrity job](#integrity) describes the checks and how to refresh the inventory.
16. `lint` (typed Oxlint with unused directive errors, then the three ESLint bridges in parallel)
17. `verify:comments` (git-diff ratchet: no new source comment text or additional copies of an existing comment in any changed or untracked file since the base)
18. `verify:ui-suppressions` (the shadcn allowance for each file and rule cannot grow)
19. `verify:service-role-clients` (the service-role client gate, with its ceiling compared to `origin/develop` when that ref is present)
20. `verify:data-boundary`
21. `verify:cms-public-sole-entry`
22. `verify:publication-firewall` (a worker's identity leaves Core only through `toPublicProjection`; see [the publication firewall](security/publication-firewall.md))
23. `verify:message-census` (every place that can send, prepare or receive mail has a row in the [message inventory](guides/development/message-inventory.md))
24. `verify:cms-override-inventory`
25. `verify:workspace-contract`
26. `verify:bun-lock-drift`
27. `verify:eslint`
28. `verify:shadcn-config`
29. `typecheck`
30. Conditional `build` / `build:<app>` (full in `--full` or production mode; CI-compatible env defaults)
31. `test:unit` (excludes `tests/unit/acceptance/` in the full profile)
32. `test:acceptance` (`node scripts/verify/acceptance-tests.mjs`), as its own stage
33. `test:oracles` (the oracle laws with the fixed seed), as its own stage

The shadcn upstream review (`bun run verify:shadcn-diff`) is not a preflight
stage or a GitHub check. It compares every installed component with the public
registry at `ui.shadcn.com`, whose rate limits and stalled connections made it
an unreliable gate. Run it by hand when refreshing components from the
registry; `packages/ui/components/shadcn/CUSTOM.md` describes it.

### Fast profile (what a push runs)

A push that does not target `production` runs the fast profile unless the
pushing environment sets `ASYM_PRE_PUSH_PROFILE=full`. Any other value of that
variable blocks the push. The fast profile checks what the branch changed
against `origin/develop` (including the index and working tree), in the full profile's
order. Stages marked _scoped_ run only when the push changes one of their
inputs and otherwise print `==> SKIP <stage> (no change to its inputs; …)`.
Shared inputs include `oxfmt.config.mts`, `tooling/quality/format.mts`,
`tooling/quality/targets.mts`, `scripts/lib/format-options.mts`,
`scripts/lib/format-source.mts`, `.gitignore`, `.prettierignore` and EditorConfig files.
When the branch diff cannot be read, every stage runs on the whole
repository; when it is empty, every scoped stage runs. Every stage runs
without the network:

1. `verify:runtime`
2. `format:check` (Oxfmt) on the changed files that still exist, or on the
   whole repository when the push changes a formatter input (the Oxfmt
   configuration, `.gitignore`, `.prettierignore` or an EditorConfig file) or
   the change list is empty
3. `verify:phase25-spec`, `verify:phase27-spec`, `verify:phase28-spec`
   (scoped)
4. `openspec:validate`, `verify:openspec-deltas`, `verify:oracles` (scoped)
5. `verify:down-sql-ownership`, `verify:migration-expand-only`,
   `verify:migration-file-rules` (scoped)
6. `verify:module-mocks`, `verify:typescript-programs`
7. `lint`, scoped to the change (see below)
8. `verify:ui-suppressions`, `verify:service-role-clients`, `verify:data-boundary`,
   `verify:cms-public-sole-entry`, `verify:publication-firewall`, `verify:message-census`, `verify:cms-override-inventory`,
   `verify:workspace-contract` (scoped);
   `verify:bun-lock-drift`, `verify:shadcn-config`
9. `typecheck` of the affected workspaces (`turbo run typecheck --affected`).
   When the push changes TypeScript or tsconfig files outside `apps/` and
   `packages/`, the same command also requests `//#typecheck:programs`. Turbo
   runs this task once even when a workspace also depends on it.
   The [opt-in local trial](delivery-pilot.md#local-type-checking) adds a
   direct comparison only when this root task is explicitly requested.

The fast profile skips `verify:typescript-programs` and `typecheck` only for
a known, nonempty diff made up entirely of `.md` files under `docs/` or
`openspec/` and the root files `README.md`, `AGENTS.md` or `CLAUDE.md`.
Workspace Markdown still triggers both checks. The full profile and CI run
both checks. To run either skipped stage directly, use
`bun run verify:typescript-programs` or `bun run typecheck`.

The scoped verifiers' input lists are in `scripts/verify/ci-preflight.mjs`
(`STAGE_INPUTS`, taken from a trace of the files each one reads, plus shared
inputs such as `bun.lock` and any `package.json`). The message inventory takes
its list from `scripts/lib/message-census-inputs.mjs`, which the check itself
uses to choose the files it reads. Each also runs in the
required `integrity` or `lint` job. `tests/unit/scripts/ci-preflight.contract.test.ts`
fails unless the list above names each fast stage by its script, in the
profile's order.

The lint stage runs the parts of `bun run lint` on what the push changed:

- the residual ESLint pass also checks all Next.js configurations when a Turbo configuration changes, to catch undeclared build variables,
- typed Oxlint (`node tooling/quality/lint.mts --typed <files>`) and the
  residual ESLint pass on the changed JavaScript and TypeScript files that
  still exist (the residual pass adds `--no-warn-ignored`, so a changed file
  its configuration ignores is not a warning);
- the TanStack Query pass (`turbo run lint:query --affected`) in the affected
  workspaces. As for typecheck, `TURBO_SCM_BASE` is the one commit that
  `git merge-base origin/develop HEAD` names; on GitHub, the pull request's own
  base branch takes the place of `develop`. Turborepo refuses to work with the
  branch name when a pull request below this one merged and left two merge
  bases. A workspace that equals the named commit, with the workspaces it
  depends on, can be left out. That commit can belong to the branch below, so
  this does not prove that the workspace is sound. The merge queue typechecks
  everything;
- the UI bridge (`bun run lint:ui <workspaces>`) in each UI workspace whose
  code, stylesheets or `components.json` changed, and in all five when
  `packages/ui` changed.

It runs the whole `bun run lint` instead when the push changes
`oxlint.config.mts`, `oxfmt.config.mts`, anything under `tooling/quality/` or
`tooling/eslint-config/` (with the exceptions below) or `tooling/typescript-config/`, any `package.json`,
`bun.lock`, an ESLint configuration file (`*eslint*.config.*`, `.eslintrc*`,
`.eslintignore`), a suppression file (`eslint-suppressions.json` or
`oxlint-suppressions.json`), a `.gitignore` or any `tsconfig*.json`, and when
the branch diff is unknown or empty. Changes to `.gitignore`, `.eslintignore`
or either suppression filename at any depth also trigger `bun run verify:eslint`
inside the lint stage before full lint. A push that changes no JavaScript or TypeScript file, Turbo configuration or UI
bridge input skips lint. Required CI's `lint` job runs the whole-repository
lint on every pull request.

Four verification records under `tooling/quality/` do not configure lint.
Changing `manual-tests.json`, `message-census.json`, `module-mock-inventory.json`
or `program-inventory.json` leaves the fast profile's lint scope up to the other
changed files. Formatting still checks the records. Other files under that
directory still trigger full lint.

It leaves out the stages that are slow. Required CI covers each of them before
the merge, the unit, acceptance and oracle tests in the merge queue:

| Left out of the fast profile       | Why                                             | Covered by                                          |
| ---------------------------------- | ----------------------------------------------- | --------------------------------------------------- |
| `skills:verify`                    | 183 s alone on a loaded Windows host            | `integrity` job (required through `ci-gate`)        |
| `verify:supabase-client-inventory` | Type-checks client use across the repository    | `format` job (required through `ci-gate`)           |
| Standalone `verify:eslint`         | Runs inside lint on ignore or suppression edits | `lint` job (required through `ci-gate`)             |
| `verify:comments`                  | Compares changed and untracked files with base  | `lint` job (required through `ci-gate`)             |
| Compilation                        | Minutes per app                                 | `build` job when the compilation plan selects apps  |
| `test:unit`                        | The longest stage                               | `test-unit` job (required through `ci-gate`)        |
| `test:acceptance`                  | Runs after the unit suite in the full profile   | `acceptance-tests` job (required through `ci-gate`) |
| `test:oracles`                     | Runs last in the full profile                   | `acceptance-tests` job (required through `ci-gate`) |

A failed stage in either profile ends with `==> FAIL <stage>`, the exact
command that re-runs that stage alone (`bun run <script>` for a plain script
stage, `bun run ci:preflight -- [--fast] --only <stage>` for one whose
command or environment the preflight builds), and the last 40 lines of its
output, then stops. A pass names the profile and, for the fast profile,
counts the stages that ran and those skipped; `--only` on a stage the
profile skipped says it did not run. Only a complete full profile prints
`==> PASS ci:preflight`.

For edits to the adopted roadmap and Studio packets, also run
`bun run verify:program-roadmap` in the canonical WSL/Linux workspace before
publication. This read-only Python 3/Node check verifies source hashes, all45
phase entries, predecessor dependency floors, recipe/requirement/scenario
coverage, declared generated views, independent checkpoint graphs and local
links. It never executes the supplied reference scripts or claims runtime
qualification. It is a scoped documentation check in addition to the unchanged
preflight stage sequence.

Regression guards: `tests/unit/scripts/ci-preflight.contract.test.ts` (stage
order of both profiles, scoping and output), `tests/unit/scripts/pre-push-handoffs.test.ts`
(profile selection), `tests/unit/scripts/local-gates.contract.test.ts` (`bun run check`), and
`tests/unit/apps/donor-missionary-unit-smoke.contract.test.ts` (app unit smoke paths).

The `.husky/pre-push` coordinator applies the production push guard first,
then runs the selected profile. Commit authors, committers, names, emails, and signatures
are not development gates. GitHub access authorizes people and approved
automation; see `docs/ops/github-access.md` for agent command authorization.

The team workflow from [PR #1428](https://github.com/Asymmetric-al/core/pull/1428)
is merged into `develop`. The shared parser accepts canonical GitHub HTTPS and
SSH remote forms, removes transport userinfo, and rejects malformed repository
targets before they reach pre-push or attribution queries. See
[GitHub access policy](ops/github-access.md) for current authorization boundaries.

### Production release guard

Direct pushes to `production` are blocked by `.husky/pre-push` unless they come from
the production release command:

```bash
bun run release:production
```

The release command checks deployment discipline, full local CI preflight, and that
`HEAD` is already reachable from fetched `develop`, then summarizes deployment
impact before pushing to `origin/production`.

**The push is the commit the gates ran on (AL-2671).** The command reads the
commit once, at its start. It computes the deployment impact for that commit
and pushes it as `<commit>^{commit}:refs/heads/production`, never `HEAD`. That
form can only be the commit object: a branch or a tag that carries the same
hexadecimal name cannot stand in for it. After its gates, right before its
last read of the release blockers and the push, it checks that `HEAD` is still
that commit and that no tracked file or index entry differs from it, and
refuses otherwise.

**Two full runs, as before.** The command runs
`bun run ci:preflight -- --full` itself, and the pre-push hook runs the full
profile again at the push: the second run is the check that the tree being
pushed is the tree that was tested. `scripts/git/pre-push.mjs` and
`scripts/git/pre-push-guard.mjs` are unchanged. GitHub's protection of
`production` requires the six checks (`ci-gate`, `e2e-gate`,
`e2e-smoke-gate`, `migrate`, `release-source-gate` and `smoke`) on the commit
at the push. The command reads none of them: `docs/ops/release-job.md`, step
4, says how to wait for them.

**Release blockers.** The command reads them at its start and again right
before the push. Each read is made against github.com, whatever host the
environment names, and a label answer or an issue row it cannot read is a
refusal.

What stays open: between the command's last check and the hook's run the
checkout could be moved by hand; the hook then tests what is checked out while
the commit the command named is pushed. The release checkout is the releasing
person's alone for the length of the release. A blocker labelled after the
last read is not seen, and GitHub does not enforce the label.

The push starts the Release
workflow, which is the only thing that deploys production; Vercel's Git
integration deploys no branch (`apps/*/vercel.json`).
Emergency bypasses require an explicit reason:

```bash
ASYM_PRODUCTION_PUSH_BYPASS_REASON="restore previous production deploy" git push origin HEAD:production
```

Run this verifier after deployment-control changes:

```bash
bun run verify:deployment-discipline
bun run verify:vercel-build-controls
```

### Phase 11 reliability proof

Run these focused checks when a change touches Sentry release wiring,
release-health monitoring, Vercel deployment controls, or backup/restore proof:

```bash
bun run verify:sentry-release
bun run verify:vercel-build-controls
bun run verify:vercel-env-inventory
bun run verify:backup-restore
```

`verify:sentry-release` proves all three Next.js configs use the shared Sentry
build options, source map upload remains disabled without `SENTRY_AUTH_TOKEN`,
release/source map upload turns on when the build-only token is present, and
Turbo hashes the Sentry build inputs.

`verify:vercel-env-inventory` prints Vercel variable names and value types by
environment for `admin`, `donor`, and `missionary`. It does not print values.

`verify:backup-restore` runs `pg_dump` and `pg_restore` between disposable
Postgres containers and reports restored row counts and marker ranges. With
`-- --database-url-env <NAME>` it restores a migrated database of this machine
into a new container and compares schema, migrations and rows
([runbook](./ops/scale-observability-reliability.md#backup-and-restore-proof)).
It must not be pointed at production data.

### CRM production cutover gate

> **Note (2026-07-06):** this cutover will never occur — Twenty CRM has been
> retired ([ADR-0001](adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md));
> the section is retained for history until the cleanup ticket removes it.

Twenty CRM is retired. Historical cutover evidence remains in
`docs/guides/operations/twenty-crm-cutover.md` and the archived OpenSpec change
`openspec/changes/archive/2026-07-02-integrate-twenty-crm-core/`. Do not re-run
that change's validation as a live production gate.

Current OpenSpec validation uses the locally pinned CLI:

```bash
bun run openspec:validate
```

---

## Fast-checks workflow (`ci.yml`)

### `format`

- _What it checks:_ Runs `bun run format:check` (Oxfmt from the root, with nested configs disabled), then `bun run verify:supabase-client-inventory`. The stateless check verifies every Supabase client factory, wrapper, call site and tracked read assertion in `apps/`, `packages/`, `scripts/` and `tests/`: zero non-generated production clients, zero untyped clients anywhere, alternate schemas restricted to `ALTERNATE_SCHEMA_ALLOWLIST` in `scripts/verify/supabase-client-inventory.mts`, and zero database read assertions.
- _Why they share a job:_ Both checks need the same checkout and dependencies. The client check runs in parallel with `integrity` without starting another runner. Either failure blocks `ci-gate`.
- _Debug locally:_ Run the command from the failing step. To repair formatting use `bun run format -- <paths>`. Follow the [Supabase client inventory instructions](#supabase-client-inventory) to check changed files locally.

#### Supabase client inventory

Use `bun run verify:supabase-client-inventory` for the same full check as CI.
No manifest file is committed.

For quicker local feedback, append `--changed`:

```sh
node --max-old-space-size=8192 scripts/verify/supabase-client-inventory.mts --check --changed
```

This mode checks changed and untracked sources since the merge base with
`origin/develop` plus their transitive importers (including namespace
re-exports). CI always runs the full scan, and `--changed` falls back to a
full scan when shared types, manifests, the lockfile, TypeScript configs, or
the verifier itself changed, or when no merge base is available.

### `integrity`

- _What it checks:_ Runs `bun run skills:verify` (skill mirrors),
  `bun run verify:phase25-spec`, `bun run verify:phase27-spec`,
  `bun run verify:phase28-spec`,
  `bun run openspec:validate`,
  `bun run verify:openspec-deltas` (including the read-only Phase 24 authority validator), and
  `bun run verify:oracles` (each oracle law still cites accepted text that
  holds its quoted clause, each oracle has its companion file, and each gap
  ledger is well formed; it runs no law), `bun run verify:down-sql-ownership`,
  `bun run verify:migration-expand-only -- --require-base`,
  `bun run verify:migration-file-rules` (each new migration that runs its own
  transaction names its recovery, and each bounds its lock waits),
  `bun run verify:module-mocks` (design L6) and
  `bun run verify:typescript-programs` (design L9, described below). On a
  pull request and in the merge queue the `verify:oracles` step sets
  `ORACLE_REVIEW_BASE`, and the check prints a notice on
  the run for each law whose cited file the change edits, so the reviewer
  reads that law again. A notice is not a failure. Locally,
  `bun run verify:oracles -- --changed-since <base>` prints the same lines.
  `verify:module-mocks` reads every direct `vi`, `vitest` and `jest` module mock
  (`mock`, `doMock`, `unstable_mockModule`), and every direct `spyOn` on a name
  declared by `import * as` or by a declaration whose value is
  `await import(...)`, in every tracked JavaScript or TypeScript file under
  `tests/`, under each app's and package's `tests/` folder and under any
  `__mocks__/` folder, and in `packages/auth/**/*.test.ts`, and fails on every
  module mock that is not a mock of an external boundary and on every such spy,
  whatever the module. The external-boundary exception is for module mocks only:
  `vi.spyOn(fs, "readFileSync")` after `import * as fs from "node:fs"` fails
  too. A call is direct when it is written on the name `vi`, `vitest` or `jest`
  itself and on the method name itself; parentheses and type-only syntax around
  the receiver, the callee, the first argument or the awaited import (`!`, `as`,
  `<T>`, `satisfies`, type arguments) do not hide it, and neither does an
  escaped letter. A call written with `new` is read as a call. It also fails on
  a tracked link or submodule at or under `tests/`, `apps/`, `packages/` or a
  `__mocks__/` folder, without reading through it, because Vitest could run a
  test file behind it that the gate cannot list, and it fails when it reads no
  file at all. It classifies a specifier by its name, not through Vitest's alias
  table: `server-only` and `@tiptap/react/menus`, which `vitest.config.mts`
  points at shims under `tests/mocks/`, stay external boundaries, and
  `@payload-config`, which it points at `apps/admin/payload.config.ts`, is
  Core-owned. `core-testing/no-mock-evasion` refuses the aliased and computed
  forms it models in the same files, except under a path Oxlint ignores: today
  `tests/fixtures/skills/` and `tests/fixtures/capability-registry/`, and any
  folder named `dist`, `build`, `out` or `coverage`, among others.
  `verify:eslint` refuses any `oxlint-disable` directive that names it or
  `vitest/no-restricted-vi-methods`, except under a folder it skips: a root
  folder such as `vendor/` or `.codex/`, or any folder named `dist`, `build`,
  `out` or `coverage`, among others. Both run in the `lint` job. Neither the
  gate nor the rule reads a mock or a spy reached through another value, for
  example: a module namespace held in an object, an array or a function result,
  passed as an argument, or re-exported by name, and then spied on; `vi` reached
  through a function result, an object property, an array element, a conditional
  or logical expression, a parameter, or a helper that re-exports it under
  another name; an awaited `vi`; or a mock method read as a value, as in
  `(vi.mock ?? vi.doMock)(…)` or `Reflect.apply(vi.mock, …)`. Those are ways
  around mock detection, which `docs/ai/rules/code-quality.md` forbids, and a
  review refuses them.
  `verify:typescript-programs` reads native compiler membership and checks it
  against `tooling/quality/program-inventory.json`. The most specific scope
  (the file itself or its nearest `dir/**`) must match each file's class and
  kind. Every scope must describe a file. Every tracked config must be a
  registered program or a named non-program. Files outside `tests/` need a
  checked program or a named exception. Only the launcher commands in
  workspace typechecks and `typecheck:programs` qualify. A Next workspace
  also runs `next typegen` first. The gate rejects `noCheck`.
  The unit matrix compiles the root programs and verifies one checked root
  per active central test. Capability-registry negative fixtures assert
  expected diagnostics.
  For scopes outside the ordinary compiler gate, CI checks the exact paths
  so an addition, removal or rename needs review even at the same count.
  After an intentional change run `node scripts/verify/typescript-programs.mts --write`
  and review the inventory diff. The optional `--check` also compares the
  dated totals. See [Programs outside the workspaces](guides/typescript-6-readiness.md#programs-outside-the-workspaces).
- _Why it exists:_ Prevents mirror and specification drift under its own check
  name. `ci-gate` requires it alongside format, lint, typecheck, build, and unit
  tests.
- _Phase 28 proof:_ Checks current generated stories, traceability and OpenSpec
  against canonical volumes, then verifies the exact 911-file tracked historical
  archive without executing its programs. Both checks are read-only and block
  drift; publication and archival consistency do not establish feature runtime
  qualification.
- _Phase 27 proof:_ Checks generated stories, OpenSpec scenarios and traceability
  against their canonical sources, then verifies the preserved publication
  evidence and tracked historical probe logs. Both checks are read-only and
  fail the job on drift; neither claims feature implementation or runtime proof.
- _Phase 24 proof:_ Preserve the normal merge-ref integrity checks, then check
  out the exact PR head (or push/workflow SHA) separately at `phase24-proof-head`
  with persisted credentials disabled. Node runs
  `scripts/cms/run-local-e2e.mjs --phase24-contract-check --candidate-sha <actual SHA>`
  from that checkout without installing dependencies there. The mode selects
  repository-only proof before runtime/environment imports and binds actual Git
  HEAD plus contract input identity; dirty tracked proof/code or a mismatched SHA
  fails the job. Capture stdout in the runner temporary directory outside both
  checkouts and upload the manifest only after success. Its favorable, adverse,
  retry and recovery evidence proves P24-01 repository graph closure with
  `runtimeProof: false`, under acceptance revision `p24-01-v2`; the broader strict
  HTTP runner retains its separate role. Local capture requires committed clean
  proof sources, and the SHA option asserts the executed checkout rather than
  assigning a caller-provided label.
- _Debug locally:_ Run the failing integrity command directly. Intentional
  skill changes use `bun run skills:sync` before `bun run skills:verify`.

### `lint`

- _What it checks:_ Runs `bun run lint` (typed Oxlint + TSRS via `tooling/quality/lint.mts`, then `node tooling/quality/eslint-bridge.mjs all` runs the residual, Query and UI passes in parallel, checking one Query workspace at a time), then `bun run verify:comments -- --require-base` (the git-diff source comment ban compares parsed comment text and multiplicity per changed or untracked file against the base. Replacing old prose or adding a duplicate fails even at the same or a lower count; deleting comments passes with no baseline file to regenerate), then `node scripts/verify/ui-suppressions.mjs --require-base` (no new or increased shadcn allowance by file and rule, compared to the pull request base SHA, merge group base SHA or previous push SHA), then `bun run verify:service-role-clients -- --require-base` (the service-role client gate; its ceiling is compared with the base branch, and a row added, or a count raised, without a new `ruling:<ID>` token fails, as does a base that cannot be resolved; see `docs/security/tenant-guard.md`), then `bun run verify:data-boundary` (architecture/data-access boundary contract over live source; gitignored Eve `.eve`, `.nitro`, and `.output` generated trees are excluded), then `bun run verify:cms-public-sole-entry` (public CMS reads confined to the published-content reader choke-point — no raw Payload reads or `overrideAccess: true` in public code paths), then `bun run verify:publication-firewall` (public and external code reads no locked-room worker identity and decides no security level itself; see [the publication firewall](security/publication-firewall.md)), then `bun run verify:message-census` (every place that can send, prepare or receive mail has a row in the message inventory, and `tooling/quality/message-census.json` matches the code), then `bun run verify:cms-override-inventory` (`overrideAccess: true` and direct `payload.db.*` calls only in the CMS service port, `apps/admin/src/cms/ports/service-port.ts`, the lock-access read and the release's pool verdict; WP6 part 2b), then `bun run verify:workspace-contract` (workspace dependency contract), then `bun run verify:bun-lock-drift` (every workspace `package.json` dependency key and range is recorded in the matching `bun.lock` `workspaces` block), then `bun run verify:eslint` (lint config contract — no legacy `.eslintrc.*` and no retired `eslint.config.*`, `.prettierrc*`, `prettier.config.*` or `biome.json[c]` file anywhere, workspace `lint` scripts call `tooling/quality/lint.mts` with `--typed`, the Query and residual commands use `tooling/quality/eslint-bridge.mjs` to reject alternative policies and implicit suppressions, and those of the five UI workspaces also call `tooling/eslint-config/lint.mjs`, `oxlint.config.mts` cross-app boundaries are active, disable directives carry tracking invariants/references, an `eslint-disable` or `eslint-enable` comment appears only where the UI bridge reads it (a `shadcn/*` rule in a UI workspace, or the vendored ReUI grid), no folder it checks holds an `.eslintignore` file (Oxlint reads one at every level), no tracked JavaScript or TypeScript file is matched by a `.gitignore` or the repository's `info/exclude` (Oxlint skips what git ignores), no source file it checks holds a block comment whose first word is `eslint`, such as `/* eslint shadcn/no-restyle: "off" */` (in a UI workspace the UI bridge would apply it as rule settings), and design-system health passes), then `bun run verify:shadcn-config` (shared shadcn config guardrails).
- _Why it exists:_ Enforces consistent code quality and prevents architecture, workspace, and ESLint config drift.
- _Debug locally:_ Run each command individually: `bun run lint`, `bun run verify:comments -- --require-base` (on a branch without `origin/develop`, pass `--base <ref>`), `bun run verify:ui-suppressions`, `bun run verify:service-role-clients -- --require-base` (on a branch without `origin/develop`, pass `--base <ref>`), `bun run verify:data-boundary`, `bun run verify:cms-public-sole-entry`, `bun run verify:publication-firewall`, `bun run verify:message-census`, `bun run verify:workspace-contract`, `bun run verify:bun-lock-drift`, `bun run verify:eslint`, and `bun run verify:shadcn-config`.

### `typecheck`

- _What it checks:_ Pull requests run Turbo's affected workspace checks against the PR base and explicitly select `//#typecheck:programs` in the same invocation. This checks the root configuration, scripts, tooling and central tests even when no workspace changed. Other events run `bun run typecheck`. Each workspace depends on the same root task. See [compiler ownership](guides/typescript-6-readiness.md#programs-outside-the-workspaces).
- _Why it exists:_ Catches type errors that TypeScript strict mode would surface at compile time but not at runtime.
- _Debug locally:_ Run `bun run typecheck`. Per-app: `bun run typecheck:donor`, `bun run typecheck:admin`, `bun run typecheck:missionary`.

### `build`

- _What it checks:_ Compiles apps selected by `scripts/verify/ci-build-policy.mjs`. Routine develop PR source/docs changes and develop pushes select no build; app-specific build configuration selects that app; shared dependency/build changes, missing diff context, production, and manual CI select all apps. Explicit full local preflight runs `bun run build` (Turborepo → `next build` for all apps). The script applies CI-equivalent env defaults (`SKIP_ENV_VALIDATION=1`, stub Supabase keys, and a stub `PAYLOAD_SECRET`) when missing.
- _Why it exists:_ Catches bundle errors, missing imports, and Next.js build-time failures that type-checking alone cannot catch.
- _On failure:_ An `if: failure()` step runs `node scripts/verify/ci-build.mjs --debug-prerender`, which rebuilds each app whose `next build` failed with `next build --debug-prerender`: server source maps, unminified stacks and every failing route instead of the first. It does nothing on a green build or when the failure came before an app build, and refuses to run outside GitHub Actions or on Vercel. The step has its own 6-minute limit, so a slow rebuild cannot use up the 15-minute job budget: the job ends failed with the compile error rather than cancelled. Running only after a failure, it cannot turn the job green. The normal build command, which Vercel also runs, never carries the flag: Next.js says a debug-prerender build must not be deployed.
- _Debug locally:_ Run `bun run build` for CI-equivalent behavior, or `bun run build:strict` to validate with real local env values only. For readable prerender errors run `bun run --cwd apps/<app> build -- --debug-prerender`.

For a bundle report from the same production compilation, run
`bun run build:donor --analyze`, `bun run build:missionary --analyze`, or
`bun run build:admin --analyze`. The runner builds shared dependencies as
usual, then runs the selected app's build directly so a cached Turbo task
cannot skip the report. Next.js saves it in the app's ignored
`.next/diagnostics/analyze/`. From the app directory,
`bunx next analyze export` reads the most recent report as JSON Lines without
building again. Reports can contain source code. Turbo excludes the report
directory from build outputs, including on later builds that reuse the same
workspace.

### `affected-tests`

- _What it checks:_ Runs `node scripts/verify/tests-naming-changes.mjs --base origin/<base branch> --run`. It selects changed tests, root Vitest files and oracles that name a changed file, and the checks that scan the changed area. Those include `SOURCE_GUARDS` for app and package source, the principal import check for source elsewhere, `BROWSER_SPEC_GUARDS` for browser specs, `REPOSITORY_GUARDS` for scripts, tests, workflows and product code, and `WEB_STUDIO_GUARDS` for what Payload's generated files are made from. [Local checks before a handback](#local-checks-before-a-handback) describes the same search.
- _When it runs:_ Only on a same-repository pull request that leaves the long tests to the merge queue. Everywhere else the whole suites run and this job is skipped.
- _Gate:_ `ci-gate` needs it. On those pull requests any result but `success` fails `ci-gate`, so the change cannot join the queue.
- _Why it exists:_ On 22 and 23 December 2026 several changes entered the queue with a failing unit test that named a file they had changed, or that scans the source. Each removed itself from the queue about 10 to 15 minutes later and restarted the changes behind it (AL-3450). On 26 December one more entered with a test that scans tests and scripts as well. The queue built it three times, and nine merge groups failed on that test.
- _Time:_ In its first six hours, 72 runs took a median of 2.3 minutes and at most 6.6. The limit is 45 minutes, because a change that touches most of the repository selects most of the unit suite, and one job runs all of it.
- _What it does not cover:_ Browser specs, database suites and the API contract check, a test that reaches a changed file only through other files, and a clash with a change that landed after the branch was last updated. The merge queue covers those.
- _Debug locally:_ `node scripts/verify/tests-naming-changes.mjs --run`.

### `affected-database`

- _What it checks:_ Prepares the same database as the `migrate` jobs (every migration, the Payload migrations, the seed and its counts), replays migrations with `node scripts/verify/supabase-migrations.mjs --hosted-defaults --nosuperuser` on a disposable database on the same server (catching missing `SET LOCAL ROLE tenant_guard` ownership brackets on the PR instead of the merge queue), then runs `node scripts/verify/database-suites-for-change.mjs` on the pull request's own commits: first the real-stack suites the pull request edits, then the suites that read the whole schema (`SCHEMA_WIDE_SUITES` in the script, including the `n6-database-gate` pre-admission wrapper catalog check).
- _Migration numbering helper:_ Before pushing or queueing a branch with new SQL migrations after `develop` advances, run `bun run db:bump-migrations` (optionally with `--after <14-digit>` or `--dry-run`) to mechanically renumber branch forward and rollback migrations above `origin/develop` and rewrite references in branch-touched files in a single pass.
- _When it runs:_ On a same-repository pull request that leaves the long tests to the merge queue and changes `supabase/migrations/`, `supabase/seed.sql`, the Payload migrations in `apps/admin/src/migrations/` or a `*.realstack*.test.ts` file. `compilation-plan` decides, and asks for the job when it cannot read the change; the job then runs the schema-wide suites only. The job is skipped everywhere else.
- _Gate:_ `ci-gate` needs it. When the plan asked for it, or gave no clear answer, any result but `success` fails `ci-gate`, so the change cannot join the queue.
- _Why it exists:_ In the week to 23 December 2026, all 29 failed merge queue runs of `ci-integration.yml` failed in a database job. This check would have stopped 18 of them on the pull request. Most came from a new function or table missing from a list that a schema-wide suite keeps (AL-3450).
- _Time:_ Preparing the database takes about two minutes and the 29 schema-wide suites a little over a minute on GitHub (estimated from their times in the merge queue). In its first ten hours, 78 runs took a median of 3.7 minutes. The longest took 24, of which one edited suite, `schema-fingerprint.realstack`, took 12. That suite is in `SLOW_SUITES` and is left to the merge queue. So are the edited suites of a change that edits more than 40. The limit is 45 minutes. It was 30 until 30 December 2026, when a change to the people import edited 28 suites: all 28 passed in 26 minutes, and the limit stopped the job after 15 of the schema-wide suites.
- _What it does not cover:_ Suites the change does not edit, a change only to a helper or script that a suite reads, and one suite that leaves rows for another. The merge queue runs every suite.
- _Keeping the list:_ Add a suite when it reads the whole catalog, needs no other suite to run first and takes a few seconds. A slower one must earn its place: `wp8a-part1` takes about 20 seconds and is listed because it failed in the queue for a migration that had not edited it. `al695-signup-terms` and `do-not-publish-targets` each undo a migration, apply it again and compare every function in three schemas, so a later migration that changes one of those functions fails them. They take about six seconds each and are listed because both failed in the queue on 26 December 2026 for a migration that had not edited them. `missionary-gifts-digests` takes about eight seconds and is listed because it failed in the queue on 29 December 2026 for a new function that touches a checksum and was not on its list. A suite missing from the list is still run by the merge queue. `tests/unit/scripts/database-suites-for-change.test.ts` fails when a listed suite is gone or no queue job runs it.
- _Debug locally:_ Commit the change, set `DATABASE_URL`, `TENANT_GUARD_IT_ADMIN_DATABASE_URL` and `RELEASE_IT_ADMIN_DATABASE_URL` to a migrated and seeded throwaway database, and run `node scripts/verify/database-suites-for-change.mjs --base origin/develop`. It refuses a database that is not marked `disposable`, because the suites change rows outside their own fixtures. It compares commits, so it does not see an edit you have not committed.

### `affected-cms`

- _What it checks:_ The two Web Studio browser steps of [`test-e2e-cms`](#test-e2e-test-e2e-cms-and-test-e2e-data-tools-needs-test-e2e-smoke), on the same eight runners, with the same seeds, servers and variables: `Run Playwright CMS E2E` (`bun run test:e2e:cms --project=chromium`) and `Web Studio tenant (admin app)` (`bun run test:e2e:web-studio-tenant`, no retries). The second runs after a failure of the first, and no runner stops another, so one run reports every failure.
- _When it runs:_ On a same-repository pull request that leaves the long tests to the merge queue and changes a file in `CMS_BROWSER_INPUTS` (`scripts/verify/cms-browser-scope.mjs`): Web Studio and its Payload configuration, patches and migrations, the CMS code in `packages/`, the donor pages that show CMS content, the specs with their helpers and seeds, what starts the servers and the browser, and this job. `compilation-plan` decides, and asks for the job when it cannot read the change. The job is skipped everywhere else.
- _Gate:_ `ci-gate` needs it. When the plan asked for it, or gave no clear answer, any result but `success` fails `ci-gate`, so the change cannot join the queue.
- _Why it exists:_ The merge queue skips `test-e2e-cms`, so these specs ran only after a merge. Between 11 and 25 December 2026, 36 of about 43 red `CI Integration` runs on `develop` came from two pull requests that broke them, #3371 and #3731 (AL-3618). Both change files on the list.
- _Share and time:_ 32 of the 200 merges up to 25 December 2026 change a file on the list, about one in six. Its first run, on 25 December 2026, took 17 minutes: 2.5 for the setup, 3.5 for the first step and 11 for the second, and no test needed a retry. On 31 December 2026, here and in `test-e2e-cms`, one runner took 9 to 15 minutes for the first step and 10 to 17 for the second. Since then several runners share the tests: four at first, when a runner took 8 to 11 minutes and no step more than 5. By 2 January 2027 the first step had grown from 36 to 78 tests, and on two slow runners one of the four shares did not finish in its 15 minutes. Now there are eight runners. The limit is 45 minutes.
- _What it does not cover:_ Code that Web Studio shares with the rest of Mission Control: `proxy.ts`, the tenant and session code in `packages/auth` and `packages/database`, `next.config.ts` and `bun.lock`. Listing the proxy, tenant and session files would run the job on 6 more of those 200 merges. The push to `develop` still runs both steps on every merge.
- _Keeping it right:_ `tests/unit/scripts/cms-browser-scope.test.ts` fails when a `@cms` spec, or a test file it loads, is not on the list. When you add code outside the listed folders that only Web Studio or the CMS pages use, add it to the list. `tests/unit/workflows/tests-once-in-merge-queue.test.ts` fails when a step here differs from the step of the same name in `test-e2e-cms`.
- _On failure:_ Also when the job is cancelled or reaches its limit, it prints the end of both server logs and uploads `affected-cms-report-<shard>` (the Playwright reports, `test-results/` and the logs), kept 7 days.
- _Debug locally:_ `bun run test:e2e:cms:local`, or the spec by path as in [Local checks before a handback](#local-checks-before-a-handback).

### `test-unit`

- _What it checks:_ Runs `bun run test:unit --no-coverage` (Vitest, targets `tests/unit/**/*.test.ts(x)`, `environment: "node"`), excluding `tests/unit/acceptance/`, which runs once in `acceptance-tests`. Each event that runs the long tests runs all of these files. Fork pull requests skip this job, a same-repository pull request leaves it to the merge queue, and there is no changed-path filter.
- _Shards:_ A matrix of six jobs (`test-unit (1)` to `test-unit (6)` in the checks list), each running `bun run test:unit --no-coverage --shard=<i>/6`. Vitest assigns files to shards by a hash of their path, in equal counts, so each file runs in exactly one shard; `tests/unit/scripts/unit-test-shards.test.ts` checks that against Vitest's own assignment. In the merge queue `fail-fast` is on, so the first red shard cancels the others and `ci-gate` fails once its remaining jobs finish, usually `build` and `acceptance-tests` within five minutes of the start; on every other event it is off and each shard finishes (AL-3450). In 24 queue groups with a unit failure on 22 and 23 December 2026, none had a failure in more than one shard. The shards wait for `lint` and `typecheck` (about three minutes), so a lint or compile error fails `ci-gate` without waiting for them. `ci-gate` needs `test-unit` and requires `"unit": "success"`; a matrix job's result is `success` only when every shard succeeded.
- _Timing:_ Across six successful merge groups on 26 December 2026, the slowest of three unit jobs took a median of 742.5 seconds. Reassigning those files to six shards projects 415.8 seconds (44% less). Repeating setup raises the median sum of runner time from 1,936 to 2,101 seconds per group. These estimates exclude runner wait and other jobs. Standard GitHub-hosted runners are free for this public repository.
- _Coverage:_ The shards collect none (AL-3537): each report covered only the files its shard ran, and nothing merged or read them. `bun run test:unit` without `--no-coverage` still collects it.
- _Why it exists:_ Validates pure logic, utilities, and shared package behaviour without a browser or network.
- _Server-entry load gate:_ `tests/unit/scripts/server-entries-load.test.ts` loads every server entry the way the hosting runtime loads it, on a Node that refuses `require()` of an ES module. What it loads, what it keeps external and what it does not cover: [the server-entry load gate](ops/server-entry-load-gate.md).
- _Debug locally:_ Run the failing file or directory with `bunx vitest run <path>`, or with `bun run test:unit <filter>` for coverage output in `coverage/` (with test filters Vitest's own matching decides which files run, acceptance files included). For a changed area, `node scripts/verify/tests-naming-changes.mjs --run` runs the tests you changed and every root Vitest file that names a file you changed. Watch a focused file with `bunx vitest <path>`. The whole suite is CI's: run `bun run test:unit`, or one CI shard's files with `bun run test:unit --shard=<i>/6`, only on a machine you do not share (Vitest hashes the forward-slash path, so the split matches CI's; on Windows the runner also leaves out `tests/unit/scripts/bun-version.test.ts`, which can move one file across a shard boundary). On POSIX hosts, workflow shell probes under `tests/unit/workflows/` require `jq` on `PATH`.

Optional focused CMS unit coverage (not a `ci.yml` job today): `bun run test:unit:cms`.

### `acceptance-tests`

- _What it checks:_ Runs `bun run test:acceptance` (`scripts/verify/acceptance-tests.mjs`). The script runs the Vitest CLI over `tests/unit/acceptance/` with the JSON reporter, reads the run summary and prints `acceptance-tests: <files> files, <passed> passed, <skipped> skipped, <failed> failed`.
- _Fails closed:_ The job fails when Vitest is missing, cannot be spawned or exits non-zero; when the JSON summary is missing or unreadable; when zero acceptance test files are collected; when zero tests execute (skipped and todo tests do not count); or when any test fails.
- _Runner:_ GitHub-hosted `ubuntu-latest`, with no `needs` and no path filter. Its job-level `if:` skips it only on a same-repository pull request that does not target `production`; it runs on every other event, including fork PRs and `merge_group`. It uses no secrets, variables or Turbo cache and inherits the workflow's read-only token permissions.
- _Gate:_ `ci-gate` needs this job and requires `"acceptance": "success"` in `CI_RESULTS`. Any other result fails `ci-gate`, except `skipped` for both this job and `test-unit` on a pull request that leaves them to the merge queue.
- _Why it exists:_ Acceptance criteria get a named check that runs before every merge, and on fork PRs, where `test-unit` is skipped. It is the only job in `ci.yml` that runs these files. The integration workflow also runs real-database acceptance suites in `migrate`.
- _Debug locally:_ Run one issue's suite with `bunx vitest run tests/unit/acceptance/issue-<number>`, or one file with `bunx vitest run <file>`. For a focused issue-2680 PostgREST run, select the running local stack with `AUTH_MAIL_SUPABASE_WORKDIR` if it uses a separate workdir, then run `ASYM_LOCAL_STACK_SUITE_PROFILE=identity node --import ./tests/fixtures/load-local-stack-suite.mjs node_modules/vitest/vitest.mjs run tests/unit/acceptance/issue-2680/{anon-closed,public-admission}.postgrest.acceptance.test.ts`. The loader supplies both the publishable and legacy anon keys. The whole suite, `bun run test:acceptance`, is CI's: run it locally only on a machine you do not share.
- _Oracle laws:_ A second step runs `bun run test:oracles` (`scripts/oracles/run.mjs`): for each workspace that has a `vitest.oracle.config.mjs`, Vitest over `tests/oracles/**/*.oracle.ts` with `ORACLE_SEED` set to the repository's seed, so two runs of one commit draw the same histories. It takes seconds and has no `if:`. A workspace with that configuration and no oracle file fails the step. A failing law prints the shrunk history and a `Replay:` or `Rerun:` line; run that line as printed, from the repository root, to reproduce it. Run one workspace with `bun run test:oracles <workspace>`.

### `ci-gate-comment`

- _What it does:_ Needs `ci-gate` and runs after it settles on a same-repository `pull_request` run. It posts one PR comment as `github-actions[bot]` that starts with the hidden marker `<!-- ci-gate-status -->`, then `ci-gate: <success|failure> on <PR head SHA>, run <run_id>` and a link to the run attempt. A new comment wakes the Samson workflow's coordinator.
- _Delete and re-post:_ Each settled run deletes every earlier `github-actions[bot]` comment whose body starts with the marker, then posts a new comment, so the PR keeps at most one. Comments by other authors, and the bot's comments without the leading marker, are never touched.
- _When it runs:_ Only for same-repository `pull_request` events where `ci-gate` is `success` or `failure`. It is skipped for fork PRs, `merge_group`, `push`, `workflow_dispatch`, a `skipped` or `cancelled` `ci-gate`, and cancelled runs, so a cancelled run posts nothing.
- _Permissions and token:_ The job alone has `permissions: pull-requests: write`; the workflow default stays read-only. Its only credential is the run's `GITHUB_TOKEN` (`GH_TOKEN: ${{ github.token }}`). It has no checkout and no actions: one inline step uses the runner's `gh`, with every input passed through step `env`.
- _Stale guard:_ Before writing, it reads the PR's current head. If the head moved since the run started, it logs a notice and writes nothing.
- _Failure tolerance:_ Any `gh` or API error (a 403 from a read-only token, a rate limit, a 5xx, or no `gh`) emits a `::warning::` and the job stays green. The step is also `continue-on-error`. `ci-gate` does not depend on this job.

### Review class on a pull request

Run `node scripts/ci/review-class.mjs --base origin/develop --head HEAD` from the repository root. It prints the class and deciding paths, including deletions. It uses the working tree’s classifier, so a branch that edits it judges itself locally. Only plain guide prose and recognized product illustrations qualify automatically for Light or Standard.

For same-repository pull requests into `develop`, the Shadscan report job compares GitHub’s test merge with its first parent, the `develop` commit for that run’s event. Re-running an older run repeats its answer even if `develop` has advanced, so use the class printed on the head that merges after the catch-up required by branch protection. The classifier, policy and workflow dependencies come from that parent. The step checks that the merge’s second parent is the PR head and reports High if it cannot verify the merge or run the classifier. Other target branches receive High. Record the class and reason in the PR body. The review rule in `docs/ai/rules/general.md` decides the class and may assign a lower one.

### Unit feedback report

`bun run test:unit:feedback` is a whole-suite command: it first runs the whole unfiltered unit suite (`bun run test:unit`), so run it only on a machine you do not share. To iterate on a shared machine, use the focused commands under `test-unit` above.

The command writes ignored artifacts to `test-results/unit-feedback/latest.md` and `test-results/unit-feedback/latest.json`, and exits with the underlying unit-test status. On failure, it reruns the failing test files with `bunx vitest run <test-file>`, at most 20 unique files by default (`UNIT_FEEDBACK_MAX_RERUNS=<number>` sets the cap), and classifies failures into remediation categories: import path, server/client boundary, fallback routing, rich-text image policy, or unrelated.

On a machine you do not share:

```bash
bun run test:unit:feedback
```

To post only failing reports to a tracking issue, on a machine you do not share:

```bash
UNIT_FEEDBACK_GITHUB_ISSUE=203 bun run test:unit:feedback
```

Coverage uses `@vitest/coverage-v8` matching the exact Vitest release and runs under Node. Line, statement, branch and function metrics cover imported source files under the configured filters; they are not a whole-repository denominator. The unit feedback report validates measured totals and reports missing, malformed or zero-total summaries as unavailable. Historical fallback reports remain historical evidence, not measured coverage. A regression proves isolated-suite merging, uncovered source/branches, TypeScript source mapping and threshold enforcement.

---

## Integration workflow (`ci-integration.yml`)

### `migrate`

- _What it does:_ Spins up a fresh Postgres 17 service container (see § Service container images), runs `node scripts/verify/supabase-migrations.mjs` to bootstrap the minimal Supabase `auth`/`storage` compatibility schemas and apply timestamped forward migrations from `supabase/migrations/`, then runs Payload migrations via `bun run cms:migrate` and verifies status with `bun run cms:migrate:status`, then applies `supabase/seed.sql`. Then checks the seeded row counts with `node scripts/verify/seed-counts.mjs`, which reads them from `supabase/seed-expectations.json` (today one row in `public.profiles`) and fails, naming the count it found, on any difference. A change to the seed updates that file; the workflow step does not change.
- The SQL verifier runs the field-policy classification gate (`scripts/verify/field-policy-census.mjs`) after all forward migrations and before reporting success. Its record is the manifest `docs/security/field-policies/manifest.json` (AL-2674), which lists every column of each classified record type with its type, nullability, category and flags on the five surfaces. It replaced the AL-491 census, a checksummed capture of the hosted schema that let no classified column be added or dropped; the census files stay in that folder as history that no gate reads. The gate fails, naming every problem, when the manifest is malformed, a column of a classified table has no entry, an entry names a column that no longer exists, a column's type, nullability, generation or pinned default differs from its entry, a classified record type has no relation, `public.receipts` exists, or `public.field_policies` does not equal the manifest's rows. A change that adds or drops a column of a classified table updates its manifest entry and its `public.field_policies` rows in the same change (`docs/security/field-policies/README.md`). Unsupported nonlocal targets are refused before any SQL runs; the old nonlocal override no longer applies. The gate reads no Git history.
- _Why it matters:_ Catches migration ordering conflicts across both SQL + Payload migration systems, plus FK/seed incompatibilities, before they reach a hosted Supabase project.
- _Debug locally:_ Run `bun run db:migrate:local` (applies migrations without seed) or `bun run seed:demo:local` (migrate + seed via helper script).
- `migrate` checks seed counts, replays donation fees and runs the core real-database suites, including tenant isolation and the RLS catalog gate. `smoke` waits for it, so leave a feature's own suites to the shards below, which pick them up by themselves.

### Parallel database jobs

All eight jobs start independently. Each rejects forks, builds the same Postgres service, applies SQL and Payload migrations, verifies their status and seeds its own database. After a successful seed every verification step runs even if an earlier proof failed. A failed proof fails its job. A failed setup or cancellation skips subsequent proofs.

- `migrate-release` runs the release database, schema fingerprint and CMS roles suites. It also runs `cms:qualify --transaction-pooler` on a disposable database on the same server. The job installs PgBouncer from Ubuntu's archive, the script starts it in transaction mode for the pooling check, and with that flag a skipped check fails the run. The hosted pooler (Supavisor) is not exercised.
- Six `migrate-program-*` jobs run the remaining real-database suites through `node scripts/github/run-realstack-shard.mjs <shard>/6`. The script discovers every `*.realstack*.test.ts` and `*.integration.acceptance.test.ts` file under `tests/unit/`, excludes suites already run explicitly by `migrate` and `migrate-release`, and gives each suite, the slowest first, to the shard that has the least to do so far. Each shard runs its suites one at a time with `--no-file-parallelism` (failing closed if any shard matches zero files). New real-database suites join a shard automatically without editing workflow globs or shard pin tables. Issue 2683 also restores the job's migrated and seeded database into a separate Postgres container.
- `scripts/github/realstack-suite-seconds.json` holds the seconds of the suites that take 30 or more, as the average of two merge queue runs of 1 January 2027 (53155796812 and 53158197322). In the second one `migrate-program-3` was cut off at its time limit, so its suites have the time of the first run alone. Suites that came after those runs have an estimate from a local run until a merge queue run has measured them. Every other suite counts as 6 seconds. The file only decides how even the shards are: a missing, old or unused entry never leaves a suite out. When one shard regularly ends long after the others, read the new times from the job logs of a merge queue run (each suite has a line with its path and its time in milliseconds) and replace the entries. A change that adds a suite of 30 seconds or more adds its entry too.
- With the weights of 31 December the slowest shard tested for 39 to 40 minutes in those two runs and the fastest for 23. Spreading the average times by the new weights gives 32 for the slowest and 30 for the fastest.
- Fifteen suites of the data imports have more cases now than in the two runs behind `realstack-suite-seconds.json`. They have the time of a full run of 31 December 2026 with those cases (53030226748).
- Each of the six jobs may take 60 minutes. The same suites can take far longer in one run than in the next: in run 53158197322 a job was cut off after 48 minutes of tests that had taken 34 one run earlier. Its log was lost, so the cause is not known. A cut-off job removes the pull request from the merge queue.

### `smoke` (needs: `migrate`)

- _What it does:_ Starts `apps/donor` on port 3005 with `SKIP_ENV_VALIDATION=1` and stub Supabase values, polls `http://127.0.0.1:3005/api/health` for up to 60 seconds, then asserts the response contains `"status":"ok"`.
- _Why it matters:_ Verifies the app boots without a crash — catches missing imports, broken middleware, and startup-time errors that build alone cannot catch.
- _Debug locally:_ Start donor the way the job does, with CI-equivalent stub values (`bash scripts/github/e2e-dev-server.sh donor start 3005`, which binds the loopback name resolved IPv4 first: on a loopback IP literal Next sends the proxy's not-found rewrite out of the server and the request answers 500, record D-19), then `curl http://127.0.0.1:3005/api/health`; or start it with real `.env.local` values (`bun run dev:donor`, port 3000), then `curl http://localhost:3000/api/health`. Expect `{"status":"ok","checks":{"supabase":"ok"},"observability":{"surface":"donor",...}}`; `observability.release` carries the commit/ref/environment metadata when the deployment provides it.

### `test-e2e-smoke` (no `needs`; starts beside `migrate`)

- _What it does:_ Re-applies SQL migrations against a fresh Postgres container through `node scripts/verify/supabase-migrations.mjs`, runs Payload migrations + status checks, then applies seed data. Playwright Chromium is installed before either dev server starts, so `bunx` does not mutate the module graph while Turbopack is compiling. The job then starts `apps/donor` on port 3005 with `E2E_AUTH_BYPASS=true` and `E2E_AUTH_TENANT_ID` set to the seed's demo organization (the demo login refuses with `503` without a canonical value), waits until `/api/health` and `/api/auth/demo-account` both succeed, starts `apps/admin` on port 3030, waits for admin `/api/health`, and runs the bounded Playwright smoke suite via `bun run test:e2e:smoke` (demo auth preflight, usability smoke, donate, Support Hub smoke, `auth-state-setup`, `tenant-scope-read`, and upload-crop under the donor-auth project). The job has a 25-minute cap, the Playwright smoke step has a 15-minute cap, and on failure it prints the dev-server logs and uploads `playwright-report/` as `playwright-smoke-report`.
- _Why it does not wait:_ It applies its own migrations and seed and starts its
  own servers, so it depends on neither `migrate` nor `smoke`. Running beside
  them makes the required path its own length (about five minutes) instead of
  all three in series (about ten). When `migrate` fails it still runs, and the
  gate still blames `migrate` first.
- _Branch behavior:_ Produces `e2e-smoke-gate`, which also needs all eight database jobs and
  `smoke`; `integration-gate` summarizes that gate. Both gates fail when any
  need is skipped, failed, or cancelled, and log one `Root cause:` line for
  the first non-success in the order of their dependencies. See § Branch protection for which contexts GitHub
  currently requires.
- _Debug locally:_ Run `bun run test:e2e:smoke` after `bun run test:e2e:auth-preflight` with donor on port 3005.
- _Coverage note:_ This bounded smoke gate is not the a11y, hydration, perf, or full auth signal. When a change affects those contracts, run the spec that covers it by path (the [browser-spec lookup](#local-checks-before-a-handback)), `bun run test:a11y` or `bun run test:perf`; the broad `bun run test:e2e` inventory is for a machine you do not share.
- _Regression guards (unit):_ `tests/unit/scripts/ci-integration-workflow.contract.test.ts` locks `integration-gate` / `e2e-smoke-gate` / `e2e-gate` wiring; `tests/unit/e2e/e2e-flake-guards.test.ts` forbids `waitForTimeout` in `tests/e2e/**/*.spec.ts`; `tests/unit/scripts/ci-preflight.contract.test.ts` locks `ci:preflight` stage order; `tests/unit/scripts/local-gates.contract.test.ts` locks `bun run check`; `tests/unit/apps/donor-missionary-unit-smoke.contract.test.ts` keeps donor/missionary unit smoke coverage and API email mock posture.

### `test-e2e`, `test-e2e-cms` and `test-e2e-data-tools` (needs: `test-e2e-smoke`)

The three jobs start together after browser smoke. Each of them, and each shard of `test-e2e-cms` and `test-e2e-data-tools`, has a fresh Postgres service, SQL and Payload migrations, the demo seed, CMS fixtures, and its own servers: donor on port 3005 and admin on 3030, or admin alone in `test-e2e-data-tools`. All use the hermetic Supabase placeholder and the seeded demo organization. The donor server reads published pages through Supabase, never from the admin server, so no job here covers a live release; `bun run test:e2e:public-release` does, on a real local stack. Playwright reuses the running servers.

- `test-e2e` runs the demo auth preflight and `bun run test:e2e:production-gate` with a ten-minute limit. Usability, donation and Support Hub already run in Chromium in the prerequisite smoke job. The extended job covers layout, accessibility, shared controls, tenant addresses, request scope, the admin and missionary boneyards, and the missionary account frame. It uploads `playwright-report` and `test-e2e-dev-logs` on failure or cancellation.
- `test-e2e-cms` runs `bun run test:e2e:cms --project=chromium` before `bun run test:e2e:web-studio-tenant`. The first step warms the Web Studio views. The second runs the tenant race cases with zero retries. The job uses eight runners, and each takes its share of both steps, split by single tests as in `test-e2e-data-tools`. Only the tests of `cms-menu-editor.spec.ts` and of `cms-page-menus.spec.ts` stay together. The steps have fifteen and twenty minutes respectively, and Playwright itself stops the second after nineteen. On one runner, the 36 tests of the first step took up to 14 minutes and 58 seconds on 31 December 2026, and the 33 of the second up to 16 minutes and 51 seconds. With four runners no step took more than 5 minutes in the first run. On 2 January 2027 the first step had 78 tests: one runner did its 21 in less than 10 minutes, and two others, which needed 1.7 times as long for each test, did not finish the same 21 in 15. With eight runners we estimate about 7 minutes for the largest share on a fast runner and 12 on a slow one. Before a share can reach a limit, add a number to `matrix.shard` here and in `affected-cms`, and count with a slow runner. Playwright calls a share without tests passed, so the summary reporter (`scripts/ci/guarded-failure-summary.cjs`) fails it. Otherwise a pattern that matches nothing would turn every runner green. On failure or cancellation, `test-e2e-cms-report-<shard>` contains that runner's reports, test results and both server logs.
- `test-e2e-data-tools` runs `bun run test:e2e:data-tools:admin`: the shell, the list of imports, a check of the shared wait for motion (`waitForMotionToEnd`), the journeys of a people import and the journeys that lead across several Data Tools pages. It uses seven runners. Playwright hands each its share of the single tests (`--fully-parallel` with `--shard`), and a runner takes them one after the other (`--workers=1`) on its own database and server, so every test has to pass as the first one on a fresh server. The step has twenty minutes and no retries. On 31 December 2026 the 145 tests took 46 minutes together, 37 of them for the 78 people imports; with four runners one share reached the limit after 35 of its 36 tests. Before a share can reach the limit, add a number to `matrix.shard`. On failure or cancellation, `test-e2e-data-tools-report-<shard>` contains that runner's test results and server log.
- Each job has a 45-minute limit and seven-day artifact retention. None can cancel another on a test failure.

- _Artifacts:_ Auth preflight, production gate, and CMS invocations use distinct
  `PLAYWRIGHT_REPORT_DIR` paths under `playwright-report/`. The default reporter
  streams each test's progress and writes an atomic, bounded
  `<stage>-run-status.json` beside each HTML-owned stage directory. The default
  local path is `playwright-report-run-status.json`. Initialization invalidates
  the preceding verdict before global setup; `phase: "setup"` and
  `totalTests: null` mean inventory is not yet known. After tests,
  `phase: "reporting"` stays `status: "running"` until HTML/JSON `onEnd`
  callbacks finish; the reporter's `onExit` then finalizes the SDK result.
  A hard kill during setup, tests, or report generation retains running status
  with no `finishedAt`, including when HTML recreates its owned folder. This
  is incomplete evidence. Missing status or configuration failure before
  reporter initialization is also incomplete evidence; reconcile the current
  invocation and timestamps before using an earlier finalized report.
  Failure uploads retain `playwright-report/` and `test-results/` for status,
  screenshots and traces, with a separate raw-artifact directory per named
  stage. Status counts describe attempts, including retries. A Playwright run
  whose config attaches the shared summary reporter
  (`scripts/verify/failure-summary-reporter.cjs`; the development smoke config
  uses its own) names in its job summary the tests that passed only on retry,
  up to 50 per category with the rest in the job log, and an incomplete run
  that started the reporter says so. The report stage's
  basename must be unique when preserving multiple invocations in one checkout.
- All three jobs use independent databases, so a failure in `migrate` still blocks the release while browser diagnostics continue. A pull request that changes Web Studio runs both CMS steps before the merge in [`affected-cms`](#affected-cms).
- _Donor-only default projects:_ When a local or CI caller sets
  `PLAYWRIGHT_INCLUDE_ADMIN=0`, `playwright.config.ts` omits the admin web
  server and the default `chromium`/`mobile-chrome` projects ignore specs that
  require admin, missionary, CMS, Support Hub, or boneyard servers. Dedicated
  admin, missionary, CMS, and boneyard scripts keep their own configs and should
  be run separately when those surfaces are in scope.
- _Every failure in one run (AL-2671):_ each browser job continues
  after an earlier one failed, each only when the servers it drives answered
  their health checks (`donor-ready`, `admin-ready`, `missionary-ready`), so
  a red production gate no longer hides the steps after it and a step never
  waits for a server that did not start. A step runs after an earlier TEST
  failed, never after the setup it needs failed: when the seed, the CMS
  fixtures or the browser install (`id: chromium`, the last common setup
  step) failed, no server starts and no browser step runs, and the missionary
  health wait runs only when the missionary app started
  (`steps.missionary-start.outcome == 'success'`). No step sets
  `continue-on-error`, so the job is red when any step failed. Every step
  after the browser install is listed by name with its condition in
  `tests/unit/workflows/full-browser-job-every-failure.test.ts`: a new step,
  however it is spelled, fails that pin until it is listed.
- _Debug locally:_ For local diagnosis, run the spec by path as shown under “Local checks before a handback”. A release PR runs `bun run test:e2e:production-gate`. Other test entry points include `bun run test:e2e:cms` for portable CMS/admin coverage, `bun run test:e2e:cms:local` for the local seed-dependent CMS proof, `bun run test:e2e:cms:strict` (CMS strict env) and `bun run test:perf` (perf-only suites). `bun run test:e2e:strict` (core strict env) selects the same broad inventory as `bun run test:e2e`, and `bun run test:e2e --project=chromium` runs that inventory under Chromium only: run them only on a machine you do not share. Use `bun run test:e2e:ui` for interactive debugging.

### `instant-nav`

- _What it does:_ Builds donor in production mode with the Next.js testing API exposed (`VERCEL_ENV=preview`, `EXPOSE_TESTING_API=1`), starts it on port 3006 and runs the `instant()` navigation guards in `tests/e2e/instant-navigation.spec.ts` with `--retries=0`. See `instant-nav.rig.md`. On its own scope decision (below) it then runs `bun run test:e2e:staff-idle-limit:production`. This step builds Mission Control once in production mode against the Supabase stub (no testing API). It runs `tests/e2e/staff-idle-limit.spec.ts`, `tests/e2e/admin-tenant-address.spec.ts`, `tests/e2e/admin-request-scope.spec.ts` and `tests/e2e/staff-session-ended-notice.spec.ts` in that order with `--retries=0`. The build and all four specs share one 20-minute cap. The runner resets the stub before the second, third and fourth specs. A failed spec fails the step but the remaining specs still run. A failed reset stops the run. The second proves, among other things, that a link prefetched before a person's access is revoked shows no row of that organization. The third proves that an open page stops using a scope that no longer holds: a tab left open when another person signs in, an organization or assignment switch, and an answer that arrives after the assignment is revoked. Its answers are made up at the network boundary, so it proves what the page does, not what the server allows. One of its cases needs the development sign-in and skips here; `test-e2e` runs it. The fourth uses an isolated browser fixture to check that when the session ends, only the notice remains visible on screen and in print, with Sign in again as the only action. The job's cap is 35 minutes.
- _When it runs:_ Production PRs and pushes, manual dispatch, and same-repository PRs into `develop`. On `develop` PRs a first step, `node scripts/verify/instant-navigation-scope.mjs`, makes two decisions from the change set and logs the reason for each. `run=` says whether the change can affect donor or the guards (donor, shared packages, tooling, vendored packages, root scripts, `tests/e2e/**`, Playwright configuration, root manifests, lockfile, Turbo and TypeScript configuration, or this workflow); if not, the donor build, server and guards are skipped. `idle=` says whether it can affect the staff idle limit spec (Mission Control, any app's `proxy.ts`, and the same shared inputs except the donor app; `packages/**` covers the reporter and its request reader in `packages/ui`, `packages/database/session-activity.ts`, `packages/auth/**` and `packages/api/src/auth/**`); if not, that step is skipped. The shared setup (canvas prebuild, Bun, dependencies, Chromium) is skipped only when both say no. So a PR that changes only a Mission Control screen builds Mission Control and runs the spec without the donor build and guards, and one that changes only a donor screen runs the guards without the spec. An unknown change set runs both. That step runs only on `develop` PRs, so production PRs and pushes and dispatch never depend on it. Only a `develop` PR for which it wrote exactly `run=false` or `idle=false` skips that half; when it wrote nothing both run, and when it fails the job fails.
- _Branch behavior:_ On `develop` it is a visible, non-required check: no gate needs it and it has no `continue-on-error`, so a failure shows red without blocking a merge. On `production`, `e2e-gate` requires it to succeed.
- _Debug locally:_ Follow `instant-nav.rig.md`; `next dev` cannot produce a valid verdict for these guards.

### `tenant-address-production`

- _What it does:_ Applies the SQL and Payload migrations to a fresh Postgres container, then runs `bun run test:e2e:tenant-address:production`: it builds Mission Control and the missionary app in production mode against the Supabase stub, and runs their tenant-address specs and the one Web Studio case that needs the stub's session refresh, with `--retries=0`.
- _Why it matters:_ The production blocks of these specs skip on the development servers of `test-e2e`. `instant-nav` runs most of Mission Control's block; the missionary block, the `instant()` case and the two Web Studio cases run only here.
- _Branch behavior:_ Runs on production PRs and pushes and on manual dispatch, about six minutes. It compiles two apps, so it never runs on a `develop` PR or push or in the merge queue. No gate needs it and it has no `continue-on-error`, so a failure shows red and blocks nothing.
- _Debug locally:_ See [the tenant-address specs on production builds](ai/rules/testing.md#the-tenant-address-specs-on-production-builds). On failure the job uploads `test-results/` (traces, screenshots, video) for 7 days.

### Service container images

- Twenty jobs run one `postgres` service each: the eight database jobs, `smoke`, `test-e2e-smoke`,
  `test-e2e`, `test-e2e-cms`, `test-e2e-data-tools` and `tenant-address-production` here, `affected-database` and `affected-cms` (`ci.yml`), `api-contract` (`api-contract.yml`), `local-supabase`
  (`local-supabase.yml`), `preview-database` (`qa-smoke-preview-deploy.yml`)
  and `release-database` (`release.yml`). Each pulls
  `ghcr.io/asymmetric-al/core-ci-postgres:17.11-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24`,
  the organization's copy of `public.ecr.aws/docker/library/postgres:17.11-alpine`
  at the same digest (§ Mirror CI images workflow). `POSTGRES_IMAGE` and
  `POSTGREST_IMAGE` in `scripts/api-contract/stack.mjs` name the same Postgres
  digest and `ghcr.io/asymmetric-al/core-ci-postgrest:v16.4` at the digest of
  `public.ecr.aws/supabase/postgrest:v16.4`.
- Each service creates its server with the arguments of `CI_SERVICE_INITDB_ARGS`
  in `scripts/lib/database-locale.mjs`: the text order of the hosted databases,
  `jit` off as in both of them, and `fsync`, `synchronous_commit` and
  `full_page_writes` off, because the server is thrown away with its job. A crash
  of the runner's machine can lose or damage the data, and a crash of Postgres
  alone can lose the last commits. Both fail the job.
  Never give the last three to a database somebody keeps.
- The pull uses the workflow's own token: each service sets `credentials:` to
  `github.actor` and `github.token`, and each of the six workflows grants
  `packages: read`, `ci.yml` to its two jobs alone. The runner uses those credentials itself, before the first
  step, and hands them to no step (the `api-contract` job's own login step,
  below, is given the token separately). No repository secret is needed. There is no
  fallback to a public registry: a digest the mirror does not hold fails the
  job at "Initialize containers".
- _`api-contract` and PostgREST:_ the registry token is never on disk, in the
  environment or on a command line while code from the pull request runs. Its
  first step rejects a fork's pull request; its second, before checkout,
  calls tools by absolute path only, logs in to a throwaway Docker
  configuration with the token on standard input, pulls the PostgREST digest
  and logs out and deletes that configuration on any exit. `stack.mjs` then
  runs the image with `--pull never` and stops if it is missing.
  `tests/unit/workflows/ci-image-pulls.test.ts` fails if that order or the
  logout changes, or if `stack.mjs` pulls.
- _Fork pull requests:_ a job's services start before its first step. Eleven of
  the twenty jobs can start for a fork's pull request: the eight database jobs, `smoke`,
  `local-supabase` and `api-contract`. Each pulls its service image and then
  fails at its first step, "Reject fork pull requests". `affected-database`, `affected-cms`, `test-e2e-smoke`,
  `test-e2e`, `test-e2e-cms`, `test-e2e-data-tools` and `tenant-address-production` skip forks in their job condition; `preview-database` needs the
  preview `deploy` job, which skips a fork's pull request; `release-database`
  never runs on a pull request. GitHub turns every write permission of a
  fork's run into read, so such a run can at most read these two packages and
  cannot write anything; the only `packages: write` is in
  `mirror-ci-images.yml`, which never runs on a pull request. Whether the pull
  succeeds or not, the fork's run fails. The workflow-token `credentials:` is
  the one job-level token use the fork model in
  `tests/unit/helpers/workflow-yaml.ts` accepts; a repository secret there
  still fails it.
- The digest pins the reviewed bytes even when the tag moves.
  `tests/unit/workflows/ci-image-pulls.test.ts` fails if an `image:` line of a
  workflow, or an image of `stack.mjs`, names a digest that
  `.github/ci-images.json` does not list, or names the public registry again.
- _Bump:_ add the new digest to `.github/ci-images.json`, merge, and dispatch
  the mirror (§ Mirror CI images workflow); then update every such `image:`
  line and `POSTGRES_IMAGE` (or `POSTGREST_IMAGE`) in `stack.mjs` together.
- _Local runs:_ `bun run test:api-contract:up` does not pull. Run
  `docker pull` for the two mirrored images first, after `docker login ghcr.io`
  with a token that can read packages while the packages are private.

---

## API Contract workflow (`api-contract.yml`)

Its job, `api-contract`, is a required check on `develop` (owner ruling of
2026-12-03; see [Branch protection](#branch-protection)). Because it is
required, the workflow runs on every pull request, with no path filter, in the merge queue
(`merge_group`) and on manual dispatch: a required
check that a path filter skips never reports, and the pull request waits for
it. On a same-repository pull request the job is skipped and the merge queue
runs it. It starts PostgREST on a fresh Postgres service after applying the same
migrations and demo seed as `migrate`.
The job first reserves port 54401, where PostgREST listens, so Linux cannot
give it to an outgoing download.
The tests exercise statically resolvable `packages/api` selects, real missionary
portal reads, the configured row cap, and tenant isolation. The isolation sweep
verifies each fixture caller's subject and tenant claim, then reports which
tables produced isolation evidence, lacked fixture evidence, or refused access.
The required unit job also runs the pure tests under `tests/unit/api-contract/`;
`workflow-paths.test.ts` there fails if the pull-request trigger gains any
filter (paths, branches or types), the `merge_group` trigger is removed, or
the `api-contract` job's `if` is anything but the merge-queue rule.

For a local run on a disposable Docker stack:

```bash
bun run test:api-contract:up
bun run test:api-contract
bun run test:api-contract:down
```

## Oracles workflow (`oracles.yml`)

The deeper tier of the behavior oracles
(`openspec/changes/adopt-tanstack-oracles`). It is advisory: neither job is a
required check and `ci-gate` does not wait for it. The laws themselves run in
required CI, in `acceptance-tests`. This workflow answers two questions that
run cannot.

- `gaps` runs `bun run oracles:gaps` on every same-repository pull request,
  on pushes to `develop` and on manual dispatch. The queue still runs the required fixed-seed laws. The gap
  check changes the code each law owns, one change at a time, and reports
  each change that no law noticed. The upstream tool exits 0 whenever a run
  completes, with gaps open or not, so the job's result comes from
  `scripts/oracles/gaps.mjs`, which reads the tool's `results.json`. It fails
  unless the run completed, no law failed on unchanged code, every oracle
  file ran with nothing skipped, every owned source was judged, and every
  open gap is listed in that oracle's `<name>.oracle.gaps.json` with the same
  change and outcome, a class and a reason. A listed gap is an open gap that
  is reported, not a closed one; the count is printed on every run. Each
  workspace's `results.json`, `summary.md` and log are uploaded as the
  `oracle-gaps-<sha>` artifact.
  The job sets no `ORACLE_GAPS_CONTEXTS`, so the gate tries two fewer changes
  at once than the runner has CPUs. Each change has ten seconds of clock time,
  and more of them at once slow each other down: at three on a four-CPU
  runner, slow runners cut changes short and reported them as `timeout`
  (AL-3618).
- `explore` runs weekly (Monday 06:23 UTC) and on manual dispatch:
  `bun run test:oracles --explore` draws fresh seeds and runs ten times the
  histories. Each property's seed is written to the job summary. To replay
  one, run `ORACLE_SEED=<seed> ORACLE_RUNS_MULTIPLIER=10 bun run test:oracles <workspace> -- -t <property id>`:
  the multiplier repeats the whole ten-times campaign, where the default
  count would stop before a history found late in it. A failure also prints
  a `Replay:` line that runs its one failing history. A `Rerun:` line needs
  the same multiplier before it.

A red `gaps` job is read before it is fixed. An unlisted gap is closed by a
history, an observation or a law that accepted text supports, and listed only
when it cannot be closed; a listed gap that changed, whose code is gone, or
whose file no oracle owns any more fails until the ledger is corrected. A failure the tool itself caused (an
internal error, a timeout under load) is recorded on the issue that tracks
the tool's reliability, not hidden by a retry. The gate itself runs a change
that used up its ten seconds once more, alone, and judges that second result
against the ledger. A second timeout fails the job. A change the ledger lists
as a `timeout` is not run again, and with more than ten timeouts none is. To
count the tool's failures, search the job's console log (`gh run view <run id>
--log`). The gate prints `ran out of time in the full run` once for each change
it ran again, also in a run that passes, and `more than the 10 the gate runs
again` once when it ran none again. The uploaded `gate.log` holds only the
tool's own lines.

The job becomes a required check only by an owner ruling, as `api-contract`
did. The proposed condition is 30 consecutive completed runs on `develop`
with no failure caused by the tool.

Locally, the gap check runs on Linux (CI or WSL), not on native Windows. `bun run oracles:gaps
<workspace>` runs one workspace; `bun run oracles:gaps <workspace> -- --only
<id>` reruns single changes and is not a gate result.

## Release workflow (`release.yml`)

The one release job per environment of plan 7.4 and 7.5. The runbook, with
the secrets it needs by name and the owner's steps to switch it on, is
[docs/ops/release-job.md](ops/release-job.md).

- _Triggers:_ a push to `production`, and manual dispatch from `production`
  (`release`, `set-environment-marker`, `first-rebuild`,
  `set-cms-role-passwords`). One run per database at a time; never cancelled.
- _`release-database`:_ replays every migration on an empty Postgres and
  fingerprints it; preflight (target project, environment marker, migration
  order); `supabase db push`; the CMS role passwords; Payload migrations as
  `cms_owner`, whose login only this step holds, in
  `PAYLOAD_MIGRATION_DATABASE_URI`; catalog gates and fingerprint equality
  with the replay; then
  records the expected heads. An out-of-order migration stops the run before
  anything is migrated or deployed.
- _`release-deploy`:_ stages a production-target deployment of each affected
  app through Vercel's API (no production domain until promotion), checks each
  one's `/api/health/migrations`, and promotes them all only when every check
  passes. A database behind the build blocks promotion; one that is ahead
  passes.
- _Credentials:_ the GitHub environments `release-production` and
  `release-preview` are the only holders of a migration connection string. No
  application environment holds one (`bun run verify:runtime-connection-strings`),
  and Web Studio refuses to start on a protected deployment that holds
  `PAYLOAD_MIGRATION_DATABASE_URI`.
- _Pull requests that carry a migration:_ `qa-smoke-preview-deploy.yml` runs
  them in its `preview-database` job, in one repository-wide concurrency group
  that never cancels and queues the rest (`queue: max`): rebuild the disposable
  `preview` Supabase project, deploy into the `preview-database` custom
  environment, check, smoke. Other pull requests keep the per-PR group.

## Local Supabase stack workflow (`local-supabase.yml`)

The workflow runs on every pull request, every merge group and manual dispatch, with no path filter (AL-2671), so its three required checks, `local-supabase`, `local-supabase-auth-mail-a` and `local-supabase-auth-mail-b`, report on every change (see [Branch protection](#branch-protection)). On a same-repository pull request they report `skipped` and run in the merge queue instead. A newer push to a pull request cancels its older run; a manual run or one in a merge group is never cancelled.

Eight jobs start in parallel on independent stacks. `local-supabase` runs the release replay, fingerprint comparison, database proofs and guest giving. Six jobs divide the auth-mail Playwright specs between them, each with one worker and zero retries. `local-supabase-auth-mail-a` runs both `cms-local-happy-path.spec.ts` and `cms-scope.local.spec.ts` once in `auth-mail-admin` with `CMS_LOCAL_STRICT=1` and the disposable seed login. The latter uses the public-release donor server on that same stack. Before a browser opens, verification checks the services, sign-ins, migration ledgers and A1/A2/B1 fixtures. The runner fails if a required CMS case is missing, skipped or filtered out. `local-supabase-auth-mail-b-1` runs the session-cookie spec alone. Jobs `-b-2` through `-b-5` share the remaining specs. Each failed job records its own artifacts.

`local-supabase-auth-mail-b` runs no test. It is the required check for `-b-1` through `-b-5` and `local-supabase-journey` (AL-3450, AL-2682). It fails unless all six succeeded. Its log lists every result and names the first failed, cancelled or skipped job on a `Root cause:` line. Use "Re-run failed jobs" to retry the failed job and then the gate.

The giving journey runs `node scripts/e2e/run-one-gift.mjs` on a separate disposable stack. It builds the three product apps and follows a gift from a published page through Finance, the donor portal and the missionary workspace. It checks the other organization, payment retries, mail worker recovery, a monthly renewal, a partial refund, loss of access and withdrawal of a page and its image. All eleven cases must pass once. See [the journey setup and limits](../tests/unit/acceptance/issue-2682/README.md).

The mail specs are divided by measured minutes, not by count. Give a new spec to the mail job with the shortest recent runs. `tests/unit/workflows/local-supabase-every-failure.test.ts` fails unless each spec in the config belongs to exactly one mail job. The minutes behind the current division are in `openspec/changes/rebalance-ci-test-scope/design.md` §11.

- _The migration chain and the seed on the real Supabase image._ Each stack applies them with Supabase's roles and grants.
- _The email round trips of WP0b and WP1.4:_ a password recovery email in each
  app, and a sign-up confirmation that lands signed in on the host it was asked
  from, on two hosts of the donor portal.
- _The generated database types (#3298):_ `bun run db:types --check` replays
  the chain into its own container of the job's Postgres image and fails when
  `packages/database/types/supabase.generated.ts` differs from a regeneration.
  The step retries a failed attempt twice, because the pinned CLI pulls its
  `postgres-meta` image there; it does not retry stale types. The fast
  pre-push profile does not run it: it needs Docker.
- _The release job's replay against the image (WP1.6):_ the job replays the
  chain on plain Postgres as the release job does
  (`scripts/verify/supabase-migrations.mjs --hosted-defaults`) and fails
  unless that replay fingerprints exactly as the stack does. It compares
  with the image the pinned CLI starts, not with hosted; a change of the
  defaults on hosted is caught by the release's gates.
- _Missionary handler authority (WP2H):_ after fingerprinting, the route suite
  exercises task and follower writes, embedded donors, the activity UUID array,
  the missionary directory, portal and profile against the stack's PostgREST.
  It checks the selected organization and denied assignments using the local
  stack's service role, not a mocked RPC.
- _Mission Control CRM reads (WP4a)._ Signed-in staff call each CRM read
  through Auth and PostgREST. The suite checks tenant isolation, personal
  preference ownership, worker names, and the governed export's anonymous
  donors and audit rows. In `local-supabase-auth-mail-b-4`, the CRM journey signs in to search records
  in each organization, read relationships, and create and read a note.
  The CRM list journeys check all five scopes with staff sign-ins, shared
  addresses, organization changes, access refusal and accessible controls.
  The relationships journey, in `local-supabase-auth-mail-b-2`, covers both tabs, shared filters, ended records,
  protected aliases and Member Care access at phone, tablet and desktop widths.
- _Support reply by email (AL-1743)._ In `local-supabase-auth-mail-b-3`, staff
  with real logins answer an email that came in through the signed webhook and the
  inbound job. The journey covers a send whose answers are lost, a newer message,
  both kinds of refusal and the handover to Member Care. The mail service is a
  stand-in on the runner. Only this run's Mission Control has the reply switch on.
- _Platform operator second factor (WP2c):_ `node scripts/e2e/run-operator-mfa.mjs`
  tests TOTP enrolment and challenge against local Auth, the caller's operator
  check through PostgREST, and the operator CLI against the same database.
  Once the stack starts and the PostgreSQL client is installed, the proof runs
  even if a preceding suite fails, unless the job is cancelled. Missing stack values fail the proof.
- Each job first reserves ports 54320-54329, where the stack listens. Without that, Linux can give one of them to an outgoing download, and the stack cannot start while that connection is open or lingers after it closes. The runner's own connections are older than the job and can hold one of these ports too, so the step then closes any active connection on them; the runner opens another.
- Each job uses the repository's pinned Supabase CLI and the same three-attempt stack start. The first job compares the seeded stack with plain Postgres before any suite writes. The mail jobs install Chromium and pass their file lists to `bun run test:e2e:auth-mail`.
- `scripts/github/run-local-stack-suites.mjs` finds `*.postgrest.acceptance.test.ts` and `*.localstack.test.ts` in the acceptance tree. Each issue’s `local-stack.json` selects its existing environment profile by suffix, with filename overrides for exceptions and extra plain-database suites that also run on the stack. A new file using an existing profile is picked up automatically. An unmapped fixture fails discovery. The run also fails when a file reports no passing test, or when the stack skipped a test whose title has neither `(fails, never skips)` nor `@manual`. A `*.realstack.acceptance.test.ts` file runs only when its `local-stack.json` names it. It must pass like the others, but the check on skipped titles leaves it out, because its other tests run in the database jobs. The operator MFA suite retains its own launcher.
- _Auth-mail case limit:_ Each case gets four minutes and one attempt. Across 20 green Local Supabase Stack runs sampled on 2 December 2026, including seven with #2927 merged, the longest passing case took about 108 seconds (Playwright displayed 1.8 minutes). Twice that duration rounds up to four minutes. The job summary names each failed case and gives the command to rerun it against a running local Supabase stack. If a healthy case times out twice in a week, use the new timings to raise the limit.
- After setup, proofs run when the stack and PostgreSQL client succeeded and the job is still active. Browser journeys also require a successful Chromium install. The suite runner uses one Vitest worker and continues after a failed invocation, then returns failure if any suite failed. Each job keeps its failure logs and uploads its own artifact.
- _Run it locally:_ `tests/e2e/README.md`, "Auth email round trips".

## Mirror CI images workflow (`mirror-ci-images.yml`)

Keeps a copy of each pinned CI service image in the organization's GitHub
Container Registry, so a job can pull it with the workflow's own token instead
of anonymously from a public registry.

- _The list:_ `.github/ci-images.json` is the one place that names each
  mirrored image: its public `source` (registry, repository and tag), its
  `digest`, and its `mirror` under `ghcr.io/asymmetric-al/`. Today it holds
  Postgres `17.11-alpine` (package `core-ci-postgres`) and PostgREST `v16.4`
  (package `core-ci-postgrest`).
- _What it does:_ `node scripts/github/mirror-ci-images.mjs .github/ci-images.json`
  copies each image from its source digest with
  `skopeo copy --all --preserve-digests`, which fails rather than change a
  digest, then reads the manifest back from `ghcr.io` and fails unless its
  digest is the listed one. An image whose digest and tag are both already
  there is not copied again, so a second run changes nothing and does not ask
  the public registry. A digest that is there without its tag is copied again
  to restore the tag, and that copy does ask the public registry. The token
  goes to `skopeo login` on standard input only.
- _When it runs:_ manual dispatch and a daily schedule, from `develop` only:
  its first step fails on any other ref. It never runs on a pull request.
- _What that step cannot stop:_ `workflow_dispatch` runs the workflow file of
  the ref it is dispatched from, so a person with write access to this
  repository can dispatch a changed copy from their own branch, with
  `packages: write` on the organization's packages. They cannot change what
  `develop`'s jobs pull, since those pin a digest, and a fork or an outsider
  cannot dispatch at all. Such a run shows as a package version whose digest
  is not in `.github/ci-images.json` (compare
  `gh api /orgs/Asymmetric-al/packages/container/<package>/versions` with the
  list), and in the workflow's run history as a run on a ref other than
  `develop`.
- _Permissions:_ it is the only workflow with `packages: write`
  (`tests/unit/workflows/mirror-ci-images.test.ts` fails if another workflow
  asks for it).
- _First run:_ a package that a workflow publishes with its `GITHUB_TOKEN` is
  linked to that workflow's repository, and the repository gets admin access
  to it, so the first run creates both packages and links them to this
  repository. If a package of the same name already exists without that link,
  the push is refused: an organization owner opens the package's settings and,
  under "Manage Actions access", adds this repository with the Write role.
- _Bump:_ a pull request cannot pull a digest the mirror does not hold yet, and
  the mirror runs only from `develop`. So a bump is two pull requests: first
  add the new digest to the list beside the old one, merge it and dispatch this
  workflow; then switch the `image:` lines and drop the old entry.

## Branch protection

Workflow YAML is the source of truth for the jobs Core emits. GitHub's
branch-protection API is the source of truth for which contexts are currently
required. Those two sets must not be conflated.

### Live required checks

Verified through the GitHub branch-protection API on 2026-12-19:

- `develop` requires eight contexts:
  `ci-gate`, `e2e-smoke-gate`, `migrate`, `smoke`, `local-supabase`,
  `local-supabase-auth-mail-a`, `local-supabase-auth-mail-b` and
  `api-contract`. `ci-gate` comes from `ci.yml`; `e2e-smoke-gate`, `migrate`
  and `smoke` from `ci-integration.yml`; the three `local-supabase*` contexts
  from `local-supabase.yml`; and `api-contract`, required by the owner's
  ruling of 2026-12-03, from `api-contract.yml`.
  `tests/unit/workflows/required-ci-checks.test.ts` reads the first sentence
  of this bullet and fails unless `REQUIRED_CHECKS` in
  `tests/unit/helpers/required-ci-checks.ts` names exactly these contexts,
  so the guard that proves a required check cannot pass while its work
  failed covers each of them. A change to `develop`'s protection updates
  this list, its date and that helper together; the test does not call
  GitHub, so only a new readback shows that the list is still the live set.
  GitHub names a check by its job's `name:` when one is set and accepts a
  required context from any Actions job, so the guard reads every file under
  `.github/workflows/`: each of these jobs must report exactly its context
  (no other `name:`, no matrix), and no other job may report one. Within
  each required job and the jobs it needs, a step must run on every
  `develop` pull request, push and merge-queue run once nothing before it
  failed: an earlier step counts as `success` or `skipped` as it would on
  that event, a condition may read only what that event fixes (the event
  name, the repository, the base ref, a pull request's head repository, the
  ref only on a push), and only the exact two-line fork reject, `failure()`
  or `failure() || cancelled()` diagnostics and the named affected/full typecheck pair may be skipped by
  design. `docs/ai/rules/testing.md` lists the rules and the guard's known
  limits (its run-line scan is a denylist, and work under exactly
  one of those two conditions is accepted).
- `develop` merges through GitHub's merge queue, read back on 2026-12-19.
  The classic rule no longer asks a branch to be up to date
  (`required_status_checks.strict` is `false`); the repository ruleset
  `develop merge queue` (id 29991479, active, no bypass actor) requires the
  queue in its place. Its settings: merge commits, every entry must pass the
  required checks (`ALLGREEN`), at most 3 entries built at once and 5 merged
  together, a wait of 1 minute for a first entry, and a check timeout of 120
  minutes. A pull request whose eight contexts passed is added with **Merge
  when ready**; GitHub refuses a direct merge. From a shell, add it through
  the API, bound to the head that was checked:
  `gh api graphql -f query='mutation($id:ID!,$sha:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha}){mergeQueueEntry{position}}}' -f id="$(gh pr view <number> --json id --jq .id)" -f sha=<head commit>`.
  `gh pr merge <number>` was refused both times it was tried on 2026-12-19,
  with "Auto merge is not allowed for this repository" (the repository
  setting `allow_auto_merge` is `false`): once while required checks were
  pending, and once with all eight green and the non-required `test-e2e`
  failed. For each entry GitHub pushes a
  `gh-readonly-queue/develop/...` branch that holds `develop`, the entries
  ahead of it and the pull request, and `ci.yml`, `ci-integration.yml`,
  `local-supabase.yml` and `api-contract.yml` run on it under `merge_group`
  and report the eight contexts; `test-e2e` is skipped there by design. This
  is the first run of the long tests for the change. So a
  pull request is tested against the `develop` it merges into without a
  manual branch update and a second run of its own checks. A failed or
  timed-out entry leaves the queue and its pull request stays open. The
  first entry, #3332, joined at 17:36:46Z on 2026-12-19 and was merged at
  18:14:15Z as `b9d878e27b`, the commit the queue had tested: the eight
  contexts reported `success` on it, and `test-e2e` and `e2e-gate` were
  skipped. Until AL-3537 the push of that commit to `develop` then started
  the same workflows on it once more. Readback:
  `gh api repos/Asymmetric-al/core/rules/branches/develop --jq '.[].type'`
  prints `merge_queue`, and
  `gh api repos/Asymmetric-al/core/branches/develop/protection --jq .required_status_checks.strict`
  prints `false`.

  **Turn the queue off** (repository admin, in this order, so `develop` is
  never unprotected):
  1. Put the push triggers for `develop` back first. Without the queue nothing
     else tests the commit that lands. Revert commit `e95d838060` (AL-3537)
     through the queue. Git reports conflicts. Delete `develop-landed.yml` and
     its test. In `local-supabase.yml` only the comment at the top conflicts:
     keep today's text and correct what it says about the push to `develop`.
     If another file conflicts by then, keep today's text and put back only
     the push to `develop`. The revert returns `develop` to the push triggers
     of `ci.yml`, `local-supabase.yml` and `api-contract.yml`. Do not revert
     the whole pull request: #3557 landed inside #3572, and that merge also
     holds the alert for failed runs on `develop`. Do not continue until the
     push of the revert to `develop` has started all three workflows.
  2. Put the long tests back on pull requests. They run only in the queue, so
     without it a pull request would merge on skipped checks. The change that
     moved them (AL-3450, pull request #3529) no longer reverts cleanly, so
     write a new one and land it through the queue:
     - Every [long test](#where-the-long-tests-run) except `smoke`, which
       follows `migrate`, has a group in its job-level `if:` that keeps it off
       most pull requests:
       `github.event_name != 'pull_request' || github.base_ref == 'production'`.
       In most of these jobs the group goes on with
       `|| github.event.pull_request.head.repo.full_name != github.repository`.
       Remove the whole group, including that last part, in `ci.yml`,
       `ci-integration.yml`, `local-supabase.yml` and `api-contract.yml`. Keep
       the other conditions (`always()`, the `merge_group` one and the group
       that compares the repository with `==`), and delete an `if:` that has
       none left.
     - Make `deferTestsToQueue` in `scripts/verify/ci-build-policy.mjs` return
       `false`, so that `ci-gate` stops accepting skipped tests.
     - Update the tests and documents that state the rule.
       `git diff --name-only 4aac3ab883^1 4aac3ab883` lists the tests and some
       of the documents. `git grep -il 'merge queue' -- '*.md'` finds the rest.
       Leave dated records as they are.

     Then open or update one pull request into `develop` and confirm that all
     eight required checks ran and none was skipped. Do not continue until they
     did.

  3. In the classic `develop` rule, tick **Require branches to be up to date
     before merging**. Every pull request that ran before step 2 landed must
     now update, which runs its long tests.
  4. Empty the queue: remove each entry, or let it drain. GitHub's
     documentation does not say what happens to entries when the rule goes away.
  5. Disable the `develop merge queue` ruleset. The first readback above no
     longer prints `merge_queue`, and the second prints `true`.

  To turn it on again, reverse the order: activate the ruleset, clear the
  classic setting, and only then leave the long tests to the queue and remove
  the push triggers. Every required check must report on `merge_group` while the
  queue is on. Require the queue by a ruleset, not the classic rule's own box,
  because the REST branch-protection response does not show that box. GitHub
  offers the queue here only while the repository is public and owned by an
  organization; a private repository needs GitHub Enterprise Cloud.

- `production` uses strict status checks and requires `ci-gate`, `e2e-gate`,
  `e2e-smoke-gate`, `migrate`, `release-source-gate`, and `smoke`.
- Both branches enforce administrators and disable force pushes and deletion.
  `develop` requires zero approving reviews and resolved conversations;
  `production` requires resolved conversations and uses the release path rather
  than a PR-review requirement.
- `integration-gate` remains a workflow summary job but is not currently a
  required branch-protection context.
- `acceptance-tests` is not a required status check. It is enforced through
  `ci-gate`, which needs it and fails unless it succeeded or the merge queue
  will run it.
- `ci-gate-comment` is not a required status check. It only reports the
  settled `ci-gate` result as a PR comment.
- The `gaps` and `explore` jobs of `oracles.yml` are not required status
  checks. The oracle laws are enforced through `ci-gate`, by the
  `acceptance-tests` job.
- `release-source-gate` is defined in `release-source.yml` for production PRs.
  It runs from the trusted default branch with a read-only token and verifies
  that the PR head is already reachable from `develop` through GitHub's compare
  API, without checking out PR code. It does not run when a pull request is
  edited: one moved onto `production` from another base has skipped its long
  tests, so it stays blocked until it is closed and reopened (or gets a new
  commit), which starts those tests too. Checks belong to the commit, so never
  open a second pull request from a release commit into another branch: its
  skipped tests would replace the release's results.
- The canonical repository has no `main` branch. Legacy `main: false`
  deployment configuration is a deny-only compatibility rule, not evidence of
  a live protected branch.

Commit metadata is not a CI or branch authorization gate. GitHub access and
native branch protection control repository writes and merges.

### Code ownership

- `.github/CODEOWNERS` is the single source of code ownership; there is no
  other CODEOWNERS file.
- Owners are people only: Blake (`@II-ricky-bobby-II`) and Conrad
  (`@cobmojo`). GitHub Apps cannot be code owners, so agent roles are not
  listed; per-role identities are tracked in #2156.
- `*` defaults to both owners. Explicit entries name the same owners for
  `.github/workflows/`, `.github/CODEOWNERS`, `docs/ai/skills/`,
  `supabase/migrations/` and `apps/admin/src/migrations/`.
- The document-cutover entries (#2067) come last because the last matching
  pattern wins: Blake or Conrad own the allowlist, and only Blake owns
  committed proofs.
- CODEOWNERS routes review requests. `develop` does not require code-owner
  review, so ownership entries do not block merges by themselves.

---

## Turborepo cache

Only `typecheck` and `build` run cacheable Turbo tasks. They use Vercel's
remote cache when [the token and team](../.github/SECRETS.md) are configured.
Each job restores and saves its own local `.turbo/` archive with `actions/cache`.
The key `turbo-${{ github.job }}-${{ runner.os }}-bun-${{ env.BUN_VERSION }}-${{ github.sha }}`
keeps the jobs from competing to save different outputs under the same key.
The restore prefix omits only the SHA. Formatting, lint and unit jobs get
neither the archive nor the remote cache credentials. Both workspace lint
tasks remain uncached.

The root typecheck task keeps Turbo's default inputs except for Markdown in
the documentation, specification and skill trees and the bundled Next.js
manual. Shared build inputs include the runtime pins, root manifest, build
scripts and vendored PDF archives. Product builds hash the release SHA
variables, the preview testing flag and their Next.js configuration helpers.
For the compile-only job, the build dispatcher omits `GITHUB_SHA` and sets
`SENTRY_RELEASE=ci-compile` so unchanged apps can reuse a prior result.
An explicit Sentry release or upload token preserves the original environment.
Deployments run the app build scripts directly. Package builds that run TSRS
hash its launcher and invocation helper.

### Workspace package resolution in unit tests

The Vitest workspace pinning plugin resolves exported `@asym/*` imports through
Vite using the package in the current checkout as the self-reference anchor.
Declared export conditions, wildcard mappings and denied subpaths remain owned
by Vite/package exports. A missing declared target fails instead of falling
through to private source or another checkout. Filesystem fallback applies only
to workspace packages with no `exports` field. The focused resolver tests compare
actual Vite resolution with Node 24 for public, private and conditional paths.

The data-boundary scanner excludes generated `.output` and `.nitro` paths only
inside `packages/eve-runtime`; directories with the same names elsewhere remain
subject to the retired Twenty runtime guard.

## Development deployment checkpoints (AL-1921)

Vercel's Git integration deploys no branch in any of the three app configs; production deploys only through the Release workflow. Development hosts remain on their last successful deployment until an explicit checkpoint refreshes them. This is deliberate during active development; compile-time integration errors may be discovered at the next QA checkpoint. Dependency and build-configuration PRs still request compilation.

The existing same-repository, non-draft, `qa:smoke` gate is retained. The preview helper pins Vercel CLI, checks the selected Core app/team, pulls preview settings from the monorepo root, builds locally, and uploads prebuilt output. It removes local `.vercel` state before each app and in a finalizer, and suppresses raw CLI output that could contain environment values. Build output and downloaded environment files must never become diagnostic artifacts.

Production branch protections and source ancestry checks are unchanged. `release:production` always uses `ci:preflight -- --full`, including when its source is `develop`.

## Self-hosted runner security

All seven former Proxmox CI jobs now use literal `ubuntu-latest`; the approved self-hosted-reachable workflow set (R1) is explicitly empty. The unit test `tests/unit/scripts/self-hosted-runner-guard.test.ts` enforces rules R1–R3 across every workflow file: conservative reachability (R1), trigger restrictions (R2) and privileged-trigger hygiene (R3). Proxmox infrastructure remains intact. The policy, legacy `CI_RUNNER_FALLBACK` compatibility, old-branch rollout, safe rollback, threat model and maintainer checklist are in [Self-hosted runner security](ops/self-hosted-runners.md).
