# Proposal

## Why

No CI test sends an application query through the Supabase Data API
(PostgREST). The `migrate` job stops at SQL, and every browser job points at a
placeholder backend, so the defects that escaped in the last 90 days all sat on
that seam: a selected column no migration creates (fixed in 23f2bd454), five
reads embedding a relationship that does not exist (#2269), a private schema
queried through PostgREST (#1560, fe954896d), the 1,000-row cap truncating gift
totals (1eb444a5f) and five policies allowing anonymous cross-tenant reads
(#2312). An executed check on the migrated database finds each of these by
name; a mocked one cannot.

## What Changes

- A CI workflow, `.github/workflows/api-contract.yml`, that builds
  the same plain Postgres 17 database as the `migrate` job (compat bootstrap,
  every migration, the demo seed), starts PostgREST on it with the exposed
  schemas and row cap that `supabase/config.toml` declares, and mints its own
  short-lived tokens for users in two tenants. No GoTrue and no Supabase CLI.
- A harness script that prepares that database for PostgREST (local test setup
  only, never a migration) and starts and stops uniquely named containers, so a
  developer can run the same check on a workstation.
- Tests under `tests/integration/api-contract/`, with the ones that need no
  stack under `tests/unit/api-contract/` (so the required unit run enforces
  them too), that:
  - execute every statically resolvable `.select(...)` in `packages/api/src`
    against its table through PostgREST, so a phantom column, a missing
    relationship embed or an unexposed schema fails with the source location,
    the select string and PostgREST's error;
  - run real `packages/api` missionary-portal read functions with a real
    `supabase-js` client against two tenants and assert on the rows returned;
  - check that a read matching more rows than the declared row cap returns
    exactly the cap;
  - probe every tenant table as a user of each of two tenants and as `anon`,
    after proving each user's token reaches the database with its subject and
    its tenant claim, fail when a row comes back that is another tenant's and
    no ruling makes public, require evidence on the core tenant tables in both
    directions, and list per run which tables were evidenced, readable without
    evidence, or refused for lack of privilege (which proves nothing on plain
    Postgres, where hosted default grants are absent).
- A required check on `develop` (amended 2026-12-03, see Authority). It runs
  on every pull request, in the merge queue and on `develop`. It was first
  added as an advisory check on path-filtered pull requests, to be promoted
  after it had run cleanly; of its last 60 runs before promotion, 59
  succeeded, one was cancelled and none failed.

## Capabilities

### New Capabilities

- `api-contract-verification`: executed verification that application reads
  match the migrated schema as the Data API serves it, and that the Data API
  keeps tenants apart, on a disposable database in CI.

### Modified Capabilities

None. The check observes existing behaviour; it changes no product
requirement.

## Authority

Owner ruling of 2026-11-18 on step 5 of the repository-quality program
(issue #2708). Step 5 as offered: "Real-backend job: start with PostgREST on
the already-migrated Postgres using minted tenant tokens, then money-path
tests." Owner: "do #5". The same ruling adds: "Keep in mind there is currently
active constriction of the supabase database/rls/auth at the moment." and
"work carefully to not break anything or cause any regression in quality."

Scope taken from that ruling for this change: the PostgREST check and its
read-path and tenant-isolation tests. The money-path tests are deferred (see
Non-goals) because the in-flight database work replaces that code. The
review-fix passes of 2026-11-18 (#2708, independent reviews "REVIEW e" and
"REVIEW e2") stay inside that scope: they make the same tests fail when what
they name is broken, keep the harness off resources it did not create, and
word the change to what it proves; they need no new ruling. The second pass
also found that the seed tenant's claim does not resolve; that defect is
reported, not fixed, under the same ruling's caution about the in-flight
database work.

Amendment of 2026-12-03: promotion to a required check. Asked whether the API
contract check and the local Supabase workflow should become required checks
(test-confidence program, open question OQ-1), the owner delegated the choice:
"just do modern best practices. but we are not in production yet. also don't
over-engineer thing or create needless complexity. we just need an excellent,
complete, and accurate, but not over built test suite." Under that ruling the
API contract check becomes a required check on `develop`: it is deterministic
(pinned images from the organization's mirror, no repository secrets), none
of its last 60 runs (2026-12-02 to 2026-12-03) failed (59 succeeded, one was
cancelled), and a job takes about two minutes. A required check must report
on every pull request, so the pull-request path filter goes and a
`merge_group` trigger is added. The local Supabase workflow stays advisory and
path-filtered, unchanged.

## Non-goals

- No change to migrations, the seed, row-level security policies, grants,
  `packages/auth/**` or `packages/api` product code. A defect the check finds is
  reported, not fixed here.
- No money-path tests (Stripe webhook claim, donation saga, refunds, pledges,
  staged gifts). The ratified AL-2671 plan (WP8, "Money kernel") replaces those
  routes and writers; tests for them wait for the new commands.
- No duplicate of the full local Supabase stack that AL-2673 adds
  (`local-supabase.yml`, migration-chain guard on the real image). This check
  stays on the plain-Postgres path and is built so its tests can move onto that
  stack later.
- No edit to `ci.yml` or `ci-integration.yml`. The first pass also made no
  required-check or branch-protection change and left `docs/ci.md` and the
  root `package.json` alone. The 2026-12-03 amendment (see Authority) makes the
  check required: it updates `docs/ci.md` and the lists of `develop`'s
  required checks, and a repository admin adds `api-contract` to `develop`'s
  branch protection after that change merges.

## Impact

- The original delivery added new files only: the workflow, a harness script
  under `scripts/`, the tests and their Vitest configuration under
  `tests/integration/api-contract/`, the pure tests under
  `tests/unit/api-contract/`, and this change. The 2026-12-03 promotion also
  edits existing files (see Non-goals).
- CI cost: one hosted job per pull request, merge queue entry and `develop`
  push, about the `migrate` job's database build plus under a minute of tests
  (sampled jobs of 2026-12-02 and 2026-12-03 took 1m44s to 2m15s). The pure
  tests add a few seconds to the required unit run.
- Rollback of the promotion: remove `api-contract` from `develop`'s required
  checks first (a required check that never reports blocks every pull
  request), then revert the promotion changes together. That restores the
  previous advisory workflow and the previous required-check inventories,
  including the release guard in `scripts/verify/deployment-discipline.mjs`
  and the real-workflow test in
  `tests/unit/workflows/required-ci-checks.test.ts`. Retiring the check
  entirely would also need its other consumers removed: the tests, scripts
  and documents that name the workflow or the harness. No data, schema or
  runtime state changes.
