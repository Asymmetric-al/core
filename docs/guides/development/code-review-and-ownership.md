# Code Review and Ownership

This document defines who owns code review decisions and what contributors should expect before merging.

## Default Owners

- Repository default code owners: `@II-ricky-bobby-II` and `@cobmojo`
- Source of truth: `/.github/CODEOWNERS` (the only CODEOWNERS file)

GitHub uses CODEOWNERS to route reviews on pull requests that touch owned paths.
Ownership is not authorization: listing an owner does not grant a repository
role, satisfy any independent-approval rule by itself, or bypass checks, branch
protection, conversation resolution, or the production release guard.

## Review Expectations

- Keep PRs focused and small when possible.
- Include a clear PR summary and test plan.
- Resolve reviewer feedback before merge.
- Do not merge when required status checks are failing.

## Required Gates by Branch

GitHub's live branch rules determine the required contexts. See
`docs/ci.md#branch-protection` for the dated inventory; workflow job existence
alone does not prove that GitHub requires that context. The canonical repository
has no `main` branch; do not create or target one.

## What Each Gate Covers

- `ci-gate` covers:
  - `compilation-plan` and the requested `build`
  - `format`
  - `integrity`
  - `lint`
  - `typecheck`
  - `test-unit` (all three shards)
  - `acceptance-tests` (including the fixed-seed oracle laws)
- `integration-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `smoke` (app boot + health check)
  - `e2e-smoke-gate` (summary gate for the six database jobs, `smoke` and `test-e2e-smoke`)
- `e2e-smoke-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `migrate-release` (release database suites and Payload qualification)
  - `migrate-program-1` ([non-`w` files of issue 2681](../../ci.md#parallel-database-jobs))
  - `migrate-program-2` (issues 2674 through 2679)
  - `migrate-program-3` (issues 2670 through 2673 and the `w*` files of issue 2681)
  - `migrate-program-4` (issue 2680, issues 2682 through 2689 and the feature-issue suites)
  - `smoke` (app boot + health check)
  - `test-e2e-smoke` (`bun run test:e2e:smoke`)
- `e2e-gate` covers:
  - bounded production-release Playwright coverage through
    `bun run test:e2e:production-gate`
  - app-specific boneyard smoke checks
  - portable `@cms` coverage; local-seed-only `@cms-local` proof stays in
    `bun run test:e2e:cms:local`
  - On `develop`, the full `test-e2e` job runs only after the merge, so it blocks
    nothing, but a failure fails the run; bounded smoke has its own
    `e2e-smoke-gate`, which `integration-gate` also depends on

## Contributor PR Checklist

- Confirm the normal PR base is `develop`. Internal developers push a canonical
  feature branch; external contributors push a fork branch.
- Run the local checks sized by the change before opening or updating a PR
  (`docs/ai/rules/general.md`, CI gate): `git push` runs the fast profile, and
  the merge queue runs the whole suites once, before the change lands.
- If your change affects a screen or a route a person sees, also run the
  browser spec that drives it, by the script its CI step runs (`docs/ci.md`,
  "Local checks before a handback"), for example
  `bun run test:e2e:production-gate`. The whole browser suite is CI's.
- Confirm branch target is correct: `develop` for development validation and
  `production` only for an intentional production release.

## Changing Ownership

To change owners:

1. Update `/.github/CODEOWNERS`.
2. Open a PR describing why ownership changed.
3. Ask an applicable current owner/maintainer to review. GitHub's live branch
   rules determine whether that review is sufficient to merge.
