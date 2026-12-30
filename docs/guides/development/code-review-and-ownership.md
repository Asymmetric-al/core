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
  - `test-unit` (all shards)
  - `acceptance-tests` (including the fixed-seed oracle laws)
- `integration-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `smoke` (app boot + health check)
  - `e2e-smoke-gate` (summary gate for the eight database jobs, `smoke` and `test-e2e-smoke`)
- `e2e-smoke-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `migrate-release` (release database suites and Payload qualification)
  - `migrate-program-1` (issue 2676 and [issue 2681 files ending in a–e](../../ci.md#parallel-database-jobs))
  - `migrate-program-2` (issues 2670 through 2674, 2677 and 2678)
  - `migrate-program-3` (issue 2680 and issue 2681 files ending in f–r)
  - `migrate-program-4` (issue 2675 and the feature-issue suites)
  - `migrate-program-5` (issues 2679 and 2686 through 2689, and issue 2681 files ending in s)
  - `migrate-program-6` (issues 2682 through 2685 and all other issue 2681 files)
  - `smoke` (app boot + health check)
  - `test-e2e-smoke` (`bun run test:e2e:smoke`)
- `e2e-gate` covers:
  - bounded production-release Playwright coverage through
    `bun run test:e2e:production-gate`. The usability, donation and Support
    Hub specs are not in that script: they run first, in `test-e2e-smoke`,
    which `test-e2e` needs
  - app-specific boneyard smoke checks
  - portable `@cms` coverage, in `test-e2e-cms`; local-seed-only `@cms-local`
    proof stays in `bun run test:e2e:cms:local`
  - the Data Tools shell and the journeys of a people import, in
    `test-e2e-data-tools`
  - On `develop`, the full `test-e2e`, `test-e2e-cms` and
    `test-e2e-data-tools` jobs run only after
    the merge, so they block nothing, but a failure fails the run; bounded
    smoke has its own `e2e-smoke-gate`, which `integration-gate` also depends
    on

## Contributor PR Checklist

- Confirm the normal PR base is `develop`. Internal developers push a canonical
  feature branch; external contributors push a fork branch.
- Run the local checks sized by the change before opening or updating a PR
  (`docs/ai/rules/general.md`, CI gate): `git push` runs the fast profile, and
  the merge queue runs the whole suites once, before the change lands.
- If your change affects a screen or a route a person sees, also run the
  browser spec that drives it, by its path and with the runner of the script
  its CI step runs (`docs/ci.md`, "Local checks before a handback"). The
  usability, donation and Support Hub specs are files of
  `bun run test:e2e:smoke`; `bun run test:e2e:production-gate` does not run
  them. The whole browser suite is CI's.
- Confirm branch target is correct: `develop` for development validation and
  `production` only for an intentional production release.

## Changing Ownership

To change owners:

1. Update `/.github/CODEOWNERS`.
2. Open a PR describing why ownership changed.
3. Ask an applicable current owner/maintainer to review. GitHub's live branch
   rules determine whether that review is sufficient to merge.
