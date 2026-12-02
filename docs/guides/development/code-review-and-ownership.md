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
  - `format`
  - `lint`
  - `typecheck`
  - `build`
  - `test-unit`
- `integration-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `smoke` (app boot + health check)
  - `e2e-smoke-gate` (summary gate for the five database jobs, `smoke` and `test-e2e-smoke`)
- `e2e-smoke-gate` covers:
  - `migrate` (DB migrations + seed verification)
  - `migrate-release` (release database suites and Payload qualification)
  - `migrate-program-2670-2674` (program database suites for issues 2670–2674)
  - `migrate-program-2675-2679` (program database suites for issues 2675–2679)
  - `migrate-program-2680-2689` (program database suites for issues 2680–2689)
  - `smoke` (app boot + health check)
  - `test-e2e-smoke` (`bun run test:e2e:smoke`)
- `e2e-gate` covers:
  - bounded production-release Playwright coverage through
    `bun run test:e2e:production-gate`
  - app-specific boneyard smoke checks
  - portable `@cms` coverage; local-seed-only `@cms-local` proof stays in
    `bun run test:e2e:cms:local`
  - On `develop`, the full `test-e2e` job remains informational (non-blocking);
    bounded smoke has its own `e2e-smoke-gate`, which `integration-gate` also
    depends on

## Contributor PR Checklist

- Confirm the normal PR base is `develop`. Internal developers push a canonical
  feature branch; external contributors push a fork branch.
- Run the local checks sized by the change before opening or updating a PR
  (`docs/ai/rules/general.md`, CI gate): `git push` runs the fast profile, and
  required CI runs the whole suites on every push to a same-repository PR.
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
