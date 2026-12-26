# Proposal

## Why

CI spends its time in the wrong places. The 136 acceptance test files run
twice on every push: inside `test-unit` and again in the `acceptance-tests`
job, so one failure shows as two red jobs. The unit-test job is the longest
required work: 13 to 20 minutes on recent develop pushes, as one job on one
runner. The required integration path chains
`migrate`, `smoke` and `test-e2e-smoke`, so it takes about ten minutes when its
longest job takes about five. Two guards run nowhere a pull request cannot
skip (`verify:shadcn-config`), or effectively never (the `instant()`
navigation guards). And a failing production build stops at its first route
with minified stacks.

## Authority

The owner ruled on 2026-11-18. Step 3 as offered: "One batch of CI edits:
exclude the acceptance directory from `test-unit`, run script tests only on
matching paths with a develop backstop, parallelise the integration jobs,
move one axe spec and `verify:shadcn-config` into required checks". Owner:
"do #3 but it must be done very intelligently. we do want to use TDD. don't
cut too harshly."

Asked on 2026-11-18 whether the `instant()` navigation tests may run on develop
pull requests even though that compiles the donor app on source-only changes
("about 2.5 runner-minutes, not a required check"), the owner replied: "yes".

On 2026-11-18, after review round 8 showed that a static selection of factory
tests kept clearing tests that read outside their inputs, the program's
integrator decided under the same step-3 instruction that the selection goes
and that the unit-test job is sharded instead, which skips nothing (see
`design.md` §2).

On 2026-12-22 the owner approved removing the second full test of each landed
commit (AL-3537), after the long tests had moved to the merge queue (AL-3450).

The owner also said: "work carefully to not break anything or cause any
regression in quality", and "Keep in mind there is currently active
constriction of the supabase database/rls/auth at the moment." This change
touches no migration, seed, row-level security policy or auth code.

The Next.js items come from the owner's direction to follow the practices in
the Next.js AI-agents guide (`.next-docs/app/guides/ai-agents.mdx`), as
assigned by the program's gap check (issue #2711).

## What Changes

- **Acceptance runs once.** `bun run test:unit` excludes
  `tests/unit/acceptance/` from a run without test filters; with filters,
  Vitest's own filter matching decides which files run. The
  dedicated, fork-safe `acceptance-tests` job keeps running the whole
  directory with its "no tests executed" guard. Real-database acceptance files
  keep running in `migrate`.
- **Unit tests run in three shards.** `test-unit` becomes a matrix of three
  shards (`bun run test:unit --no-coverage --shard=<i>/3`, `fail-fast: false`). Every unit
  test still runs on every event; Vitest assigns each file to exactly one
  shard. `ci-gate` reads the matrix result, which is `success` only when every
  shard succeeded. The slowest shard job is predicted at about 7 minutes,
  against 12 to 18 for one job; billed minutes rise by about 3 to 5 per run.
  An earlier version of this change skipped factory tests on some pull
  requests; it was withdrawn (`design.md` §2).
- **Shorter required integration path.** `test-e2e-smoke` stops waiting for
  `smoke`; it applies its own migrations and seed and starts its own servers.
  `smoke` keeps waiting for `migrate`. No required check is renamed or
  removed, and the advisory `test-e2e` job is unchanged.
- **`verify:shadcn-config` in CI.** The `lint` job runs it next to the other
  `verify:*` steps, so the `base-maia` invariant no longer depends on a local
  hook.
- **Build failures an agent can read.** When the CI `build` job fails, a
  failure-only step rebuilds the app that failed with
  `next build --debug-prerender`. The normal build command, which Vercel also
  runs, never carries the flag.
- **`instant()` guards on develop pull requests.** The `instant-nav` job also
  runs for same-repository pull requests into `develop` when donor,
  shared-package, toolchain or guard inputs change. The step that decides runs
  only on those pull requests, so production never depends on it. It stays
  out of every `develop` required check and gate job (production's `e2e-gate`
  still needs it), and its dead `continue-on-error` expression is removed so a
  failure shows as a red check.
- **The staff idle limit spec on develop pull requests (AL-2671).** The same
  job builds Mission Control against the Supabase stub and runs the staff idle
  limit spec. The decision step writes a second output for it, from Mission
  Control, every app's proxy and the shared inputs, so a pull request that
  changes only a Mission Control screen runs the spec without the donor build
  and guards, and one that changes only a donor screen runs the guards without
  the spec.
- **A running dev server keeps its lock.** The Playwright dev-server launcher
  and the CI build script stop deleting `.next/dev/lock`. At the installed
  Next.js version the lock is released by the operating system when its
  process dies; a native Windows experiment confirmed that a killed `next dev`
  does not block the next start (see `design.md`).
- **One full test per landed commit (AL-3537).** A push to `develop` no longer
  starts `ci.yml`, `local-supabase.yml` or `api-contract.yml`: the merge queue
  ran them on the same commit. A new workflow, `develop-landed.yml`, checks
  that all eight required checks succeeded there, and starts the three
  workflows and fails when they did not. It also updates the Shadscan tracking
  issue, which only a `develop` push does (`design.md` §9). A failed `test-e2e`
  now fails that push's CI Integration run, and `develop-alert.yml` reports
  failed runs on `develop` in one GitHub issue.
- **The slow mail job split (AL-3450).** `local-supabase-auth-mail-b` had grown
  to a median of about 30 minutes and was close to its limit. The first split
  left three mail jobs taking about 20 minutes. Divide the suite across five
  stacks. Keep `-a` as a required job and `-b` as the required gate over the
  other four, each of which must succeed (`design.md` §11).
- **Web Studio's browser tests before the queue (AL-3618).** A pull request that
  changes Web Studio runs the two browser suites that until now ran only after
  a merge, and `ci-gate` requires them. `queue-proof` asks again when GitHub
  lists a run late, and `windows-toolchain.yml` starts for every script its
  checks load (`design.md` §13).
- **Accuracy fixes.** A misleading comment about where instant-navigation
  compliance is enforced is corrected; `docs/ci.md` and the contributor
  documents describe the new placement.

## Non-goals

- Promoting an axe spec into the required smoke set. The spec that covers
  sign-in (`tests/e2e/accessibility.spec.ts`) runs in no CI job today, so it
  has no run record, and no axe spec covers giving. A required check must not
  be promoted without a clean record. `design.md` records what a burn-in
  needs.
- Skipping any unit test because of what a pull request changes.
- Renaming or removing any required check, re-gating one other than
  `local-supabase-auth-mail-b` (AL-3450), changing branch
  protection, the merge queue settings or review automation.
- Changing the local preflight (`scripts/verify/ci-preflight.mjs`), hooks, or
  any test under `tests/unit/acceptance/`.

## Capabilities

### New Capabilities

- `ci-verification-scope`: where and how often CI runs each kind of test and
  verifier, the fail-safe rules for running fewer tests on a pull request, the
  parallel required integration path, and CI diagnostics for failed builds.

### Modified Capabilities

- `development-build-policy`: adds one exception to routine conditional
  compilation, one donor production build for the `instant()` guards in a
  non-required job on develop pull requests, and AL-2671 adds a second in the
  same job, one Mission Control production build for the staff idle limit
  spec, each on its own change-set decision. The capability is introduced by
  the active change `reduce-development-builds` and is not yet in
  `openspec/specs`, so the delta is an ADDED requirement that names the
  scenario it qualifies (see `design.md`). It explicitly supersedes one
  clause of `reduce-development-builds` ("Instant-navigation compilation runs
  only for production or explicit QA/manual integration checks") for that one
  case; the rest of that change stays binding. A one-line pointer at the top
  of that change's `design.md` records the supersession there too. Archive
  `reduce-development-builds` first.

## Impact

- Code: `scripts/verify/unit-tests.mjs`, a new module
  `scripts/verify/instant-navigation-scope.mjs` (the instant-nav change-set
  decision), `scripts/verify/ci-build.mjs` (the debug-prerender helper and the
  lock clean-up), `tests/e2e/playwright-shared.ts` (the dev-server command),
  their unit tests, and `tests/unit/scripts/support/vitest-run-files.mjs`,
  which asks Vitest which files an argument list runs.
- Workflows: `.github/workflows/ci.yml` (`lint`, `test-unit` and `build`
  jobs), `.github/workflows/ci-integration.yml` (the `test-e2e-smoke` needs
  edge and the `instant-nav` trigger and decision step),
  `.github/workflows/local-supabase.yml` (the split mail job and its gate).
  AL-3618 adds `affected-cms` to `ci.yml` and changes `develop-landed.yml` and
  the paths of `windows-toolchain.yml`.
- Documents: `docs/ci.md`, `CONTRIBUTING.md` and `docs/ai/rules/testing.md`
  where they describe the changed placement, and a one-line pointer at the
  top of `openspec/changes/reduce-development-builds/design.md`.
- Runner time: about a sixth less unit-test worker time on every run; the
  unit-test job's wall time falls from about 12-18 minutes to about 5-7.5 per
  shard while its billed minutes rise by about 3 to 5 per run; about five
  minutes off the required integration path. One extra donor build on
  qualifying develop pull requests, off the required path.
- Rollback: revert the commits. No data, schema, credential, branch-protection
  or deployment change is involved.
