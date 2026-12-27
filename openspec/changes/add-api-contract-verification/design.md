# Design

## Context

See proposal.md, Why. Today only `ci-integration.yml`'s `migrate` job touches a
real Postgres: it runs `scripts/sql/supabase-compat-bootstrap.sql`, every
forward migration (`scripts/verify/supabase-migrations.mjs`) and
`supabase/seed.sql`, then SQL-level realstack tests. Nothing serves that
database through PostgREST.

The database, row-level security and auth are being rebuilt on local branches
that are not yet on `develop` (AL-2671 plan; AL-2673, AL-2674 and AL-2675
branches). This design builds only on seams those branches leave intact, read
from the branches without checking them out. Diffs are against this change's
base (`cf634218a`); the most integrated branch, `int/AL-2675-wp2-on-stage1`,
was read at `34f5bf731` and re-checked at `e5e5b95c0`. Files that exist only on
those branches are marked in-flight.

| Seam                                                                                                                     | Stable?       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exposed schemas `public, graphql_public`; `max_rows = 1000` (`supabase/config.toml` `[api]`)                             | Stable        | Branch diffs of `config.toml` touch only Auth settings and `[remotes.*]`                                                                                                                                                                                                                                                                                                                                  |
| Bootstrap + migrations + seed on plain Postgres 17                                                                       | Stable        | Branch bootstrap diff (+8/−1) changes only `auth.uid()` to read `request.jwt.claims`; the in-flight migrations add tables, functions and grants but no column the fixtures write is dropped                                                                                                                                                                                                               |
| PostgREST roles `authenticator` → `anon` / `authenticated` / `service_role`; JWT `role`, `sub`, `app_metadata.tenant_id` | Stable        | Bootstrap; `authz.current_tenant_id()` is defined only in `20260226113000` and unchanged on the branches. It accepts only a version 1-5 UUID, so the seed tenant's `00000000-…-0001` claim resolves to NULL (a defect the branches keep; `84561e8ad`). Application code moves tenant resolution from the claim to memberships (AL-2675 `f57383048`); the minted tokens copy what GoTrue issues either way |
| `authz.memberships (user_id, tenant_id, role, staff_role, is_active)`                                                    | Stable        | WP2a (in-flight `20261117065007`) adds nullable `granted_by` and `revoked_at`, `is_tenant_admin` defaulting to `false`, a check `is_active = (revoked_at IS NULL)` and a lifecycle trigger; the fixture's active rows with no `revoked_at` satisfy both                                                                                                                                                   |
| Missionary-portal service reads that take a client parameter                                                             | Stable        | Branch diff of `missionary-portal/service.ts` is three lines (+2/−1): it drops the profile read's tenant filter (AL-2675, NR-68); the missionaries-row lookup keeps the tenant scope the portal test asserts                                                                                                                                                                                              |
| Select strings in `packages/api/src`                                                                                     | Self-updating | Read from source on every run                                                                                                                                                                                                                                                                                                                                                                             |
| Invariant: no cross-tenant or anonymous tenant reads                                                                     | Stable        | `supabase/AGENTS.md`, `docs/security/tenant-read-floor.md`                                                                                                                                                                                                                                                                                                                                                |
| `packages/auth`, `withOperation` handlers, principal resolver                                                            | Unstable      | `context.ts` +405/−110 and `middleware.ts` +333/−18; the principal moves into `packages/auth/principal/`                                                                                                                                                                                                                                                                                                  |
| Individual policies, per-role positive visibility, `anon`/`authenticated` grants                                         | Unstable      | In-flight AL-2674 `20261117034926_close_default_privileges_and_demo_grants.sql` (not on `develop`): "Policies are not changed; WP2 rewrites them", and it revokes every `anon`/`authenticated` grant no policy admits                                                                                                                                                                                     |
| Membership RPCs (`current_user_assignments`, `current_user_memberships`)                                                 | Unstable      | In-flight `20261117065007` drops and recreates both with an `is_tenant_admin` column                                                                                                                                                                                                                                                                                                                      |
| Money path (webhook claim, saga, refunds, pledges, staged gifts)                                                         | Replaced      | AL-2671 plan WP8 "Money kernel" (WP8a, WP8c) removes the legacy writers                                                                                                                                                                                                                                                                                                                                   |

## Goals / Non-Goals

**Goals:**

- Fail by name on a phantom column, phantom embed or unexposed schema in any
  statically resolvable select in `packages/api/src`.
- Prove tenant isolation through the Data API for signed-in users of two
  tenants and for `anon`, without depending on individual policy text, and say
  exactly which tables the run proved it on.
- Run unchanged on the plain-Postgres CI path and on a workstation, without
  touching anything the run did not create.

**Non-Goals:**

- Testing route handlers, `getAuthContext` or the principal resolver.
- Asserting which rows a role may read inside its own tenant (WP2 is changing
  that); only the cross-tenant and anonymous floors are asserted.
- Money-path tests (deferred until the WP8 commands exist).

## Decisions

1. **PostgREST image: `public.ecr.aws/supabase/postgrest`, the version the
   repository's pinned Supabase CLI runs, pinned by digest.** Same build as the
   local stack and hosted projects, served from ECR Public like the CI Postgres
   image (no Docker Hub rate limits). Alternative: the static binary used by
   the #2269 recipe; rejected because it differs from the stack's build and
   needs a checksum-download step per runner.
2. **Configuration read from `supabase/config.toml`.** `db-schemas`,
   `db-max-rows` and `db-extra-search-path` mirror the Supabase stack's
   PostgREST environment, so a change to the declared API surface changes the
   check with it. A live test reads one tenant's `max_rows + 1` donors and
   asserts that exactly `max_rows` come back while the exact count reports all
   of them (the 1eb444a5f class), so the served cap is checked, not only the
   mapping.
3. **Harness setup SQL is local-only.** It gives `authenticator` a login with a
   random per-run password (Supabase's login role for PostgREST), defines
   `auth.uid()` and `auth.role()` exactly as Supabase Auth does (AL-2674 puts
   the same `auth.uid()` in the bootstrap, so that part becomes a no-op), and
   creates the empty `graphql_public` schema that Supabase's image provides
   (PostgREST refuses to load a schema cache when an exposed schema is
   missing). It grants nothing on product tables and changes no policy.
4. **Tokens are minted per run, from `auth.users`.** HS256 with a random
   per-run secret; claims copy what GoTrue issues for that row (`sub`, `role`,
   `aud`, `email`, `app_metadata`, `user_metadata`). No secret is stored or
   printed.
5. **Fixtures: tenants written per run; the seed's demo tenant is data.**
   `createTenantFixture` writes a tenant with an auth user, profile,
   staff/donor/missionary memberships, a missionary, a donor and a task, plus
   rows another tenant must not read (a gift, a pledge, a draft post and a
   draft location that no ruling makes public) and a fund, a row only its own
   tenant claim admits. Ids come from `randomUUID()` (version 4), written as
   `postgres` through only the columns that exist, and deleted afterwards; a
   fixture that fails part-way deletes what it wrote before rethrowing.
   - The isolation sweep's signed-in callers are two such tenants, A and B.
     The seed's demo user is not a caller: its tenant id
     `00000000-0000-0000-0000-000000000001` is not a version 1-5 UUID, so
     `authz.current_tenant_id()` returns NULL for its claim and every policy
     keyed on the claim admits none of its rows. As a caller it would make the
     sweep vacuous on those tables (the identity guard found this). A live
     test records the defect and fails once the claim resolves; the seed's
     rows stay in the database as rows neither caller may read.
   - The portal and row-cap tests use the service role, so the claim does not
     matter there; the portal tests read the seed tenant as tenant A.
6. **Select inventory by TypeScript AST.** Resolves string literals, template
   literals and same-file `const` strings (also through `${CONST}`
   substitution), and the table from the nearest `.from("...")` in the call
   chain, with `.schema("...")` when present. Each select runs as
   `service_role` with `limit=0`: PostgreSQL still plans the column list and
   PostgREST still resolves embeds, so no data is needed.
7. **Isolation sweep discovers tables from the catalog and reports what it
   proved.** Every table or view in the exposed schemas with a `tenant_id`
   column is probed as a user of tenant A, a user of tenant B and `anon`.
   - A leak is a row naming another tenant (any row, for `anon`) that no
     ruling makes public. NULL-tenant rows such as platform-default
     `field_policies` belong to no tenant.
   - The ruled public reads are rows, not tables: `ruled-public-reads.ts` holds
     each ruling's row predicate as the policies apply it (published and
     public posts, their comments and reactions, published locations), and the
     admin connection computes which rows are public. Any other row of those
     tables read by `anon` or by a user of another tenant is a leak.
   - A read counts as refused only when Postgres refuses the swept relation
     itself (42501 naming it); a 42501 naming a function, a schema or another
     table is an error. When a refused role still holds column privileges
     (`missionaries` grants `authenticated` `id, profile_id`), the sweep reads
     a readable single-column primary key and resolves each row's tenant
     through the admin connection; a column grant without one fails the run.
   - Keys are read page by page with the `max_rows` that
     `supabase/config.toml` declares as the page size. Each page starts after
     the rows received and only an empty page ends the read, so a served cap
     lower than the page size cannot end it early (`readAllPages`).
   - A table is evidenced for a caller when the caller could query it and the
     database holds rows that caller must not read. Donors, donations,
     donor_pledges, profiles, missionaries, posts and locations must be
     evidenced for both tenants, and posts and locations for `anon`. Each run
     prints the evidenced, readable-but-unevidenced and refused tables by name.
   - Identity guard: each signed-in caller must read its own `profiles` row by
     id, which proves its subject (the profile policies key on `auth.uid()`),
     and a row of its own tenant in `funds`, `campaigns` or `assets`, whose
     only SELECT policy for `authenticated` is `tenant_id =
     authz.current_tenant_id()`, which proves its `app_metadata.tenant_id`
     reached the database and resolved to that tenant. Tokens with tenant A's
     claims and an unknown subject, with tenant A's subject and tenant B's
     claim, and with tenant A's subject and no claim must each fail it.
8. **Known defects are explicit, specific and two-way.** A select that fails
   today because of a product defect the check found is listed in
   `known-defects.ts` with its file, table, PostgREST code, `message` (a
   stable fragment of PostgREST's message for that defect, which the failure
   must contain) and `match`, text specific to that select (the broken embed)
   that must occur in the select string or PostgREST's message. Any other
   failure fails the run, a different failure of an excused select included,
   as do an entry matching more than one failing select and an entry that
   stops failing, so the fixing change deletes its entry. Alternative: leave
   the job red until the defects are fixed; rejected because a permanently
   red job hides new regressions.
9. **Separate workflow, required on `develop`.**
   `.github/workflows/api-contract.yml`, hosted runner, `contents: read`,
   actions pinned by SHA, no secrets, not in `ci-gate`: its job
   `api-contract` is a required status check of its own (amended 2026-12-03;
   it was advisory until then). It checks out full history, as the `migrate`
   job does, because the migrate step's field-policy census reads a pinned
   base commit with `git show` (`workflow-checkout.test.ts`).
   - It runs on every pull request, in the merge queue (`merge_group`) and,
     until AL-3537 (see `rebalance-ci-test-scope`), on every `develop` push.
     The pull-request trigger has no path filter: GitHub
     never reports a check on a pull request its filter skips, so a filtered
     required check would leave such a pull request waiting.
     `workflow-paths.test.ts` fails when the trigger gains a path filter or
     loses `merge_group`. Until 2026-12-03 a path filter selected the pull
     requests, and the same test derived the job's inputs from the repository
     (imports, literal paths, the Vitest configuration chain, workspace
     packages) to prove the filter covered them; the derivation went with the
     filter, since nothing else used it. It does not edit
     `ci-integration.yml`, so no fingerprint changes.
   - The tests that need no stack (`stack-config`, `select-failures`,
     `isolation-probe`, `workflow-paths`, `workflow-checkout`) live in
     `tests/unit/api-contract/`, which the root Vitest include selects, so the
     required unit run enforces them; the API contract project includes that
     directory too. `select-inventory` and `tokens` tests stay in
     `tests/integration/api-contract/` and run only in this job.
10. **The harness touches only disposable databases and Docker resources it created.**
    The shared loopback check admits the explicit database and login named in
    `DATABASE_URL`. The harness also refuses case variants of routing keys and
    password query parameters. Local `up` and hosted CI use the same guarded
    `seed` command path. Both seeding and PostgREST setup read the disposable
    marker first and use the shared psql connection for the write, with ambient
    PostgreSQL routing settings removed and the database password passed in
    `PGPASSWORD`. PostgREST setup sends SQL over stdin in one transaction. On
    the host network PostgREST binds to `127.0.0.1`; in a container network only
    the loopback port is published.
    - The state file records each container and network as `{ name, id }`,
      the id `docker run` or `docker network create` returned. `up` and
      `prepare` replace (or reuse, for the network) only a resource whose name
      still resolves to its recorded id, removing it by that id, and refuse
      any other of the same name. Bare-name entries from older state files
      carry no id and are never trusted.
    - `down` removes, by id, only recorded resources under the configured
      prefix that still hold their recorded id, and reports each one it
      leaves and why.
    - The default state file is named after the prefix and a hash of the
      checkout's path, so two worktrees on the default prefix never share
      one.

## Risks / Trade-offs

- [In-flight migrations change grants or policies] → The sweep asserts only
  floors (no foreign-tenant rows, no anonymous rows outside the ruled rows) and
  treats a privilege refusal of the relation as no rows, so a correct rewrite
  stays green. If WP2 makes a required core table unreadable on purpose, the
  evidence assertion fails by name and the table leaves `REQUIRED_EVIDENCE`
  with the reason recorded.
- [The plain-Postgres replay has narrower grants than hosted projects until
  AL-2674's default-privilege migration lands] → On hosted projects `anon` and
  `authenticated` hold table grants by default, so a permissive policy on a
  table refused here (87 of 146 for each tenant, 140 for `anon`, today) would
  leak there and stays latent in this check. Each run lists the refused tables
  by name. A second pass with hosted-like grants applied only to the scratch
  database is possible until AL-2674 lands; it is not built.
- [The ruled predicates duplicate the policies' public-row text] → Deliberate:
  they encode the ruling, so a policy that widens past it fails. A narrower
  policy stays green; a new public read needs a ruling and an entry.
- [The plain-Postgres path hides real-stack differences] → Out of scope by
  design; the AL-2673 `local-supabase.yml` job guards the chain on the real
  image. The tests take their endpoint from environment variables so they can
  run against that stack's PostgREST once it lands.
- [Static inventory misses run-time selects] → Unresolved selects are listed
  in the output with their location, so coverage is visible.
- [Ruled public-read list drifts from policy] → One list, each entry citing its
  ruling; adding a public read means editing it in review.
- [Runner cost] → One job per pull request, merge queue entry and `develop`
  push, about the `migrate` job's build plus under a minute of tests (sampled
  jobs of 2026-12-02 and 2026-12-03 took 1m44s to 2m15s).
- [A required check that fails for reasons outside the change] → It blocks
  merges once promoted. Its images come from the organization's mirror by
  digest and it uses no repository secrets; none of its last 60 runs before
  promotion failed (59 succeeded, one was cancelled). A false red is fixed or
  its known-defect entry corrected, never made non-blocking
  (`required-ci-checks.test.ts` fails on `continue-on-error` or a swallowed
  failure in this job).
- [The sweep reads as fixture users, not as the demo user] → The fixture
  tenants carry the same staff, donor and missionary memberships as the demo
  user, and the seed's rows remain as rows they must not read, so tenant A is
  now evidenced on 18 tables (7 as the demo user). What is lost is a read as
  the demo user on tables not keyed on the claim; it returns once the seed
  tenant's claim resolves, which the known-defect test reports.
- [`CLAIM_GATED_READS` restates three policies] → If WP2 lets a token read
  `funds`, `campaigns` or `assets` without the claim, the identity guard's
  negative tests fail by name; the fix is to choose tables still gated by the
  claim, never to drop the tests.

## Migration Plan

Add the workflow, harness and tests. Promotion to a required check (owner
ruling of 2026-12-03, recorded in the proposal's Authority section) changes
the trigger first, in one change: the `pull_request` path filter goes, a
`merge_group` trigger is added so the merge queue can run it, and
`workflow-paths.test.ts` asserts both instead of the filter's coverage. After
that change merges, a repository admin adds `api-contract` to `develop`'s
required status checks; adding it earlier would leave every pull request the
old filter skipped waiting. Rollback of the promotion reverses that order:
remove the live required check first, then revert the promotion changes
together, restoring the previous advisory workflow and the previous
required-check inventories, including the release guard in
`scripts/verify/deployment-discipline.mjs` and the real-workflow test in
`tests/unit/workflows/required-ci-checks.test.ts`. Retiring the check entirely
would also need its other consumers removed.

## Open Questions

- Whether the job should move onto the AL-2673 Supabase stack once that lands
  (the tests already accept any PostgREST endpoint).
- Whether to add the hosted-like grants pass described under Risks before
  AL-2674's default-privilege migration lands.
