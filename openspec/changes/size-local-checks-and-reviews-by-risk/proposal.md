# Proposal

## Why

Core is built by one owner with a coordinator and six to eight coding agents
working at once on one workstation. Until 2 December 2026 every agent ran the
whole unit suite, the whole acceptance suite and the full local preflight
before a handback, although required CI runs the same suites on clean
machines on every push to a same-repository pull request. A measured week
(25 November to 1 December 2026, 84 merged pull requests, 1,572 workflow
runs) showed:

- the whole unit suite takes 14 to 16 minutes on that workstation when it is
  quiet and fails falsely when it is busy: 36 of 222 handoffs mention a test
  that passed when run alone;
- CI is at most 13% of a pull request's open time; the two releases of that
  week held ordinary merges for about 11.5 hours;
- the release command ran the full local profile itself and the push it then
  made ran the same profile again;
- one CI run did not report every failure: the Local Supabase Stack job and
  one browser spec stopped at their first failure, which cost two pull
  requests extra rounds on 1 December.

## Authority

The owner decided on 2 December 2026, after an analysis and an adversarial
review of it:

1. Agents stop running the whole suites locally, on two conditions: what an
   agent runs includes every test that names a file it changed, and the CI
   jobs that stopped at their first failure report all failures in one run.
2. A release is cut from a commit that does not move. One local run of the
   full profile instead of two comes only after the full review chain: three
   confirmations did not pass the one-run design of pull request 2938, so the
   two runs stay until a new design passes.
3. No merge queue on `develop`.
4. Reviews are sized by risk, with two adjustments: on high-risk work the
   confirmation attacks the fix round's new code, and a change to tests that
   guard money, identity or permissions is not low-risk.
5. The Web Studio step of the full browser job is investigated after the pull
   requests then open have merged.
6. No monthly spend on CI.

## What Changes

- The instruction files say that local checks are sized by the change and
  that required CI is the whole-suite gate (`AGENTS.md`,
  `docs/ai/rules/general.md`, `docs/ai/rules/testing.md`, `CONTRIBUTING.md`,
  `README.md`, `contribution-workflow.md`, `docs/ci.md`), with the two
  searches an agent needs: the test files that name a changed file (a tested
  script, `scripts/verify/tests-naming-changes.mjs`), and the browser spec
  that drives a changed screen.
- The fast profile's closing line no longer sends its reader to the full
  profile.
- `docs/ai/rules/general.md` sizes review by what the diff touches, and
  states the high class by what a path can do.
- `docs/ops/production-release.md` cuts a release from a branch that stays at
  the commit.
- In pull requests of their own: the full browser job starts after the
  browser smoke; the Local Supabase Stack job, the full browser job and the
  guest-giving journeys report every failure in one run; the release command
  pushes the commit its gates ran on, by its name, and its read of the release
  blockers refuses what it cannot read. The pre-push hook's own full run at
  the push stays.

## Capabilities

### New Capabilities

- `change-verification-workflow`: how a change is verified before it merges
  and before it is released. Local checks are sized by the change; required
  CI is the whole-suite gate and reports every failure in one run; review
  depth follows what the diff touches; a release is cut from a commit that
  does not move.

### Modified Capabilities

None. No accepted spec under `openspec/specs/**` requires a whole suite or
the full local profile before a pull request, and no product requirement
changes.

## Not In Scope

A merge queue, turning "up to date" off, paid or self-hosted runners, a
documents-only fast path in CI, retries on the full browser job, and any
change to what Vercel builds.

## Rollback

Each part reverts on its own. None changes data, a hosted setting, a branch
rule or the name of a required check.

- The instruction files and the search script: revert their commits. Agents
  then run the whole suites locally again. The measure that asks for it is
  in task 5.3: more than one pull request run in five whose `ci-gate` failed.
  The script is read-only and no gate calls it.
- The CI changes (every failure in one run, the full browser job after the
  browser smoke): revert the workflow commit. A job then stops at its first
  failure again; the required checks keep their names.
- The release command: revert its pull request. The command then pushes
  `HEAD` again, as before.
