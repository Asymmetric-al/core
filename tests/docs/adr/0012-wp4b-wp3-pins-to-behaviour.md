# 0012. WP4b and WP3 pins become behaviour: per-file gate scans, staff reads by role, stale exceptions, two sessions in one process, reserved funds

**Status:** Recorded on 2026-12-11 with AL-2671 (test-signal lanes T-A7 and
T-A8, from the test-signal audit of 10 December, rows A-7 and A-8). Source
comments are banned since AL-2676
([#2751](https://github.com/Asymmetric-al/core/issues/2751)), so the reasons
that record D-18 of the implementation record would have put in each frozen
file are written here and named in each edited test's title. It describes the
tests as they are and ratifies no product intent. Accepted platform intent is
in [`docs/adr/`](../../../docs/adr/README.md). Amended the same day after the
lanes' review: decisions 4, 7 and 8, the limits and the skipped cases below
record the fix round.

## Context

The audit found tests in WP4b (`issue-2677`) and WP3 (`issue-2671`,
`issue-2676`) that pin how the code is written: a regex over a migration or a
function body, a count of allowlist entries, a policy's text, a call list. A
wrong version passes each of them. Every replacement below was run against a
named wrong version on a copy of the code or on a migrated database, saw it
fail for that reason, and passed again once the version was restored (a
function by `md5(prosrc)`, a policy by an md5 of its expression).

## Decisions

1. **A retired service-role caller is judged by the gate's own scanner, file
   by file.** For each of Wave 3's twelve retired callers and Wave 2A's
   seventeen retired files, `scanSource` from
   `scripts/verify/service-role-client-gate.mjs` must find no site of any of
   its five kinds (`admin_client`, `service_role_key`,
   `workflow_admin_wrapper`, `operation_admin_context`,
   `visitor_forwarding_fetch`). The Wave 3 case also asks that the allowlist
   hold no entry and the ceiling no row of any kind for the file. The old
   Wave 3 regex knew only `getAdminClient` and `createAdminClient`, so a
   `requireWorkflowAdminClient()` call or a read of the service key passed
   it.
2. **The allowlist's size is the gate's to check.** Wave 3 pinned 52 entries
   and 72 sites, and each later wave had to restate them. The gate refuses an
   entry outside its frozen ceiling, a count above the ceiling and a count
   that differs from the sites it finds, and the `lint` job runs it with
   `--require-base`. Wave 2A re-ran the whole gate inside its case, as the
   `lint` job already does; the re-run took 119 s and timed out on Windows.
   Both are dropped; the per-file cases stand in for them.
3. **A retired deny-by-default exception is judged by the catalog gate.** On
   the migrated catalog, `evaluateTenantRlsCatalog` with the committed list
   raises no failure naming Wave 3's seven retired tables, and with each one
   added back raises exactly `STALE_HAS_POLICY` for it. This proves both that
   the list leaves them out and that the gate's stale branch would catch one
   put back, which the old key-absence check could not. The `migrate` job
   runs the whole gate over the committed lists.
4. **Staff reads are proved by reading as each role.** For `locations`,
   `workflow_notification_policies` and `post_comments`, an unpublished row
   of organization A is read by every staff subrole in `authz.staff_role`,
   each from its own fixture: the subrole in A reads exactly that row, the
   same subrole in B reads nothing. A donor and a missionary of A, and of B,
   read nothing. The location is a draft, and the comment hangs on a draft
   post still awaiting review, so neither the tenant-read policy on comments
   nor any reader's own-post rule can admit it and only the staff policy is
   under test. The old check passed any policy whose text named
   `staff_read`, including one that admits every tenant; the first
   replacement read as one development staff member only, so a policy that
   admitted development staff alone passed it (the fix round's item 1).
5. **A cached read is proved by two sessions in one process.** The same
   person reads the care dashboard snapshot as their member-care row and then
   as their finance row, in one process: the second answer has no personnel,
   activities, goals, requirements or dated contacts, and the route answers
   200 then 403. The route alone could not show a cache inside the reader,
   since its capability check refuses finance before the reader runs. The
   local-stack case needs PostgREST; its unit twin in
   `tests/unit/packages/api/admin/member-care/read-model.test.ts` does the
   same with two fake session clients and runs on every unit run. The
   `"use cache"` text check stays: vitest does not compile the directive, so
   no test here can observe the cache it would create.
6. **The N6 gate is proved on the catalog and by expiring a session.**
   `tenant_guard` owns every guarded command and lacks `CREATE` on its own
   schema after migrate; `begin_human_command` and `authz.request_assignment()`
   answer a fresh provider session and refuse one created 12 hours and 1
   minute ago (42501 with hint `SESSION_EXPIRED`, or no assignment). The
   regexes over the migration's text and the function bodies are dropped: the
   migration could change and the catalog stay right, or the reverse.
7. **Tenant status reaches Storage and the membership list.** Storage is
   proved twice. Through the Storage API on the local stack, with only the
   grants the migrations and the Storage image leave, a donor of an active
   organization uploads, reads and deletes in their own avatar folder, and is
   refused all three once the organization is suspended or closed
   (`issue-2676/tenant-status-storage.localstack.test.ts`). On plain Postgres,
   which has no Storage API, the policies are proved under privileges the
   fixture itself grants, and the case's title says so: the owner reads,
   uploads and deletes only in an active organization's folder. The upload
   carries no `RETURNING`, which would apply the read policy too and hide a
   wrong insert policy. A keyed delete applies the read policy as well, so
   the delete predicate is also evaluated alone: every `DELETE` policy on
   `storage.objects` for `authenticated`, as the same caller, against a
   synthetic object, is true in an active organization's folder and false
   in a suspended or closed one. The first replacement granted the
   privileges before its first request, so it passed with `INSERT` revoked,
   and its keyed delete masked a delete policy that ignored status (the fix
   round's items 2 and 3). `current_user_memberships` leaves out a revoked
   or deactivated row beside a live one in the same organization. The regex
   over the function's body is dropped. The membership lifecycle trigger
   keeps `is_active` and `revoked_at` in lockstep, so a wrong version that
   weakens only one of the two tests is not observable; the version run
   weakens both.
8. **Reserved funds stay out of every fund reader.** The four admin readers
   (the fund directory, the organization-funds list, its summary and its gift
   set) are called through the real `withOperation` as a tenant administrator
   on the shared giving fixture, whose fee-cover fund has the shape the
   database requires. Web Studio's lookup is proved on the migrated database:
   `readFund` from `apps/admin/src/cms/tenancy/core-session.ts` calls
   `web_studio_fund_subject` as a development staff member, through a client
   that offers `rpc` only and refuses any other function name or argument
   set. The regex over `core-session.ts` and the WP7 PR 3 migration is
   dropped, and the file becomes a real-stack file. No import form that the
   `no-restricted-imports` rule admits reaches an admin-app module from
   `tests/`, and no configuration line exempts the file, so its import
   carries the repository's reasoned `eslint-disable-next-line` directive.
9. **The operator status route is proved with a real second factor.** A new
   local-stack suite calls the route's POST on the operations name with real
   GoTrue sessions: no session 401; the operator at aal1, and a non-operator
   at aal1 and at aal2, 403 with nothing changed; the operator at aal2 404
   off the operations name, then 200 with one `tenant_status_changed` audit
   row. The mocked route test stays as a mapping test.

## What the tests prove, and what they cannot

They prove that:

- no retired caller or file regains a service-role site of any kind the
  scanner knows;
- the catalog gate fails a retired table put back on the deny-by-default
  list;
- each staff-read table answers every staff subrole of the organization,
  and neither staff of another organization nor a donor or missionary of
  either;
- the dashboard reader answers each session from that session;
- the Storage API, with the migrated grants, serves a donor of an active
  organization, and a suspended or closed organization's Storage folder is
  closed to its members, the delete policy included.

They cannot prove that:

- a site in a form the scanner does not read is absent;
- a cache that keys by session, or one built by the `"use cache"` directive
  under Next's compiler, is absent (the text check stands for the second);
- the N6 migration switched role and revoked schema creation before it
  committed: the cases read the catalog after migrate, and the final
  catalog state is the same whatever order the migration ran in. This is a
  limit of the behaviour pin, not of the gate;
- dropping only `system_purpose IS NULL` from the organization-funds list,
  summary or gift set is wrong. `funds_organization_kind_check` and
  `funds_system_kind_check` are validated constraints that make it redundant
  beside `fund_kind = 'organization'`, so no row the database accepts tells
  the two apart. The exclusion is deliberate in all three readers, and the
  review's ruling is that no product change is due.

## Skipped cases in CI

Each changed real-stack or local-stack file reports one skipped case where
its suite runs, and it is the file's guard, never a case of the suite:

- `issue-2677/wp4b-wave2a-portals…`, `issue-2677/wp4b-wave3-settings-ops…`,
  `issue-2676/tenant-status.realstack…`, `issue-2676/fund-readers.realstack…`
  and `issue-2671/n6-database-gate…`, in their `migrate-program` job: the
  guard that the migrate job supplies `TENANT_GUARD_IT_ADMIN_DATABASE_URL`
  runs only when that job lacks it, and then fails.
- `issue-2676/set-tenant-status.localstack…` and
  `issue-2676/tenant-status-storage.localstack…`, in `local-supabase`: the
  guard that requires the stack's values runs only when the job lacks them,
  and then fails.

In `ci.yml`'s `acceptance-tests` job, which has no database or stack, each of
these files skips its real-stack or local-stack suite and its guard; the jobs
above run them. No case skips for want of a value its job could give it.

## Frozen assertions kept and replaced (D-18)

| Before                                                                                                                                                                                    | After                                                                                                                                                                                                                                                                                                 | CI job                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Frozen. `issue-2677/wp4b-wave3-settings-ops…`, "retires the twelve settings and ops caller entries and leaves 52 entries with 72 sites": `entries` has length 52 and its counts sum to 72 | The per-file allowlist, ceiling and regex checks are kept; the title names this record. New per-file case: `scanSource` finds no site of any kind, and the allowlist and ceiling hold nothing for the file (decisions 1 and 2)                                                                        | `ci.yml` `acceptance-tests`; `ci-integration.yml` `migrate-program-2675-2679`                              |
| Frozen. Same file, "removes the seven retired tables from the deny-by-default exceptions and records each closure": each table is absent from the list's keys                             | The closure records and the one-entry-a-line check are kept. New real-stack case: the gate passes the seven on the committed list and fails each one put back with `STALE_HAS_POLICY` (decision 3)                                                                                                    | `ci.yml` `acceptance-tests` (kept part); `ci-integration.yml` `migrate-program-2675-2679` (new case)       |
| Frozen. Same file, "gives the retired tables staff_read or admin SELECT policies and tenant_guard isolation": each authenticated SELECT policy's text includes `staff_read`               | The `tenant_guard` isolation part is kept. New case per table: an unpublished row read by every staff subrole of A and of B, each from its own fixture, and by a donor and a missionary of A and of B (decision 4)                                                                                    | `ci-integration.yml` `migrate-program-2675-2679`                                                           |
| Frozen. `issue-2677/wp4b-wave2a-portals…`, "retires all 18 Wave 2A allowlist entries and 22 sites with zero gate failures…": a re-run of the whole gate                                   | The route-helper absence, allowlist and ceiling checks are kept. New per-file case: `scanSource` finds no site of any kind (decisions 1 and 2)                                                                                                                                                        | `ci.yml` `acceptance-tests`                                                                                |
| Frozen. `issue-2677/member-care.postgrest…`, the 9-handler case: `reads/member-care.ts` holds no `"use cache"` text                                                                       | Kept, for the reason in decision 5. Added: the two-session case and its unit twin                                                                                                                                                                                                                     | `local-supabase.yml` `local-supabase`; `ci.yml` `test-unit` (twin)                                         |
| `issue-2671/n6-database-gate…`, "replaces guarded command bodies as their owner and releases schema creation before commit": two regexes over the N6 migration                            | Ownership and no `CREATE` on the catalog (decision 6)                                                                                                                                                                                                                                                 | `ci-integration.yml` `migrate-program-2670-2674`                                                           |
| Same file, "%s checks the provider session before returning staff authority": `pg_get_functiondef` contains `private.staff_session_is_current`                                            | A fresh session answers and one 12 h 1 min old is refused, for both functions (decision 6)                                                                                                                                                                                                            | `ci-integration.yml` `migrate-program-2670-2674`                                                           |
| `issue-2676/tenant-status…`, "current_user_memberships answers nothing for a revoked row, and keeps its revoked_at test": two regexes over the function's body                            | The revoked-row case is kept. New case: a revoked or deactivated row beside a live one is left out (decision 7). Added: a Storage case titled as policy behaviour under the fixture's own grants, with the delete predicate evaluated alone, and the Storage API case on the local stack (decision 7) | `ci-integration.yml` `migrate-program-2675-2679`; `local-supabase.yml` `local-supabase` (Storage API case) |
| `issue-2676/fund-readers.acceptance.test.ts`, "%s filters system funds in its project lookup via web_studio_fund_subject": regexes over `core-session.ts` and the WP7 PR 3 migration      | The file is now `fund-readers.realstack.acceptance.test.ts`; the organization-settings case is kept. New real-stack case through `readFund`, whose client answers only `web_studio_fund_subject` (decision 8)                                                                                         | `ci.yml` `acceptance-tests` (kept case); `ci-integration.yml` `migrate-program-2675-2679` (new case)       |
| None                                                                                                                                                                                      | Added: `tests/unit/packages/api/admin/reserved-fund-readers.test.ts` (decision 8), `issue-2676/set-tenant-status.localstack.test.ts` (decision 9) and `issue-2676/tenant-status-storage.localstack.test.ts` (decision 7)                                                                              | `ci.yml` `test-unit`; `local-supabase.yml` `local-supabase`                                                |

The pull request that adds this record lists each wrong version and its
failing run.
