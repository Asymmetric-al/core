# 0011. WP5 drop safety: resolve a bare retired column against the catalog, and rehearse the Release 12 drop against every routine

**Status:** Recorded on 2026-12-10 with AL-2671 (test-signal lane T-A4, from
the test-signal audit of 10 December, row A-4). Source comments are banned
since AL-2676 ([#2751](https://github.com/Asymmetric-al/core/issues/2751)),
so the reasons that record D-18 of the implementation record would have put in
each frozen file are written here and in each edited test's title. It
describes the code as it is and ratifies no product intent. Accepted platform
intent is in [`docs/adr/`](../../../docs/adr/README.md).

## Context

Release 12's contract drops `profiles.role`, `profiles.tenant_id`,
`donors.profile_id` and `missionaries.profile_id` without CASCADE. Postgres
records no dependency from a PL/pgSQL body, or from a SQL body that is not
`BEGIN ATOMIC`, on the columns it reads, so such a reader survives the drop and
fails only when it runs, with 42703. Two checks stand in for that missing
dependency: `scripts/verify/wp5-column-references.mjs` (the scanner), which
`tests/unit/scripts/wp5-column-references.test.ts` runs over the repository,
and `tests/unit/acceptance/issue-2678/wp5-expand-drop-readiness.realstack.acceptance.test.ts`,
which runs the scanner over every live routine body and rehearses the drop.

The audit's probe s10 added
`PERFORM 1 FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE profile_id = p_user_id;`
to `private.login_party`, which every claim redemption calls. Both checks
passed: the scanner reported a bare retired column only in a statement that
named no table but the retired ones, the live scan read four schemas, and the
rehearsal exercised five paths, none of which reaches `login_party`. Probe
A4-P8 put the same read after the function's own query, on the same line.

## Decisions

1. **A bare column resolves as Postgres resolves it.** `bareFindings` walks a
   statement's query levels from the innermost out and stops at the first
   level holding a relation that carries the column. If a retired table there
   carries it, the statement reads the retired column; if another relation
   there carries it too, the statement fails today as ambiguous (42702), and
   the drop would silently make it read the other table's column. Both are
   reported. A level holding a relation the scanner cannot see into stops the
   walk unreported. `owns` answers from `options.columns`, the catalog's column
   sets that `scanText` takes as `{ table: [column, ...] }` or a `Map`; without
   them it answers for the retired tables from the scanner's own lists and
   assumes an unknown relation carries the column. The realstack suite passes
   the catalog (`pg_class` kinds `r`, `p`, `v`, `m` and `f`); the repository
   scan has none.
2. **What is not a read.** A routine's header (its arguments, return type and
   options) belongs to no statement and is blanked; a row-typed argument is
   recorded as a row variable. An insert's column list, an `ON CONFLICT` list
   and an update's `SET` targets name the written table's columns, which no
   FROM item resolves; the existing write rule covers them. In application
   code only string and template literals hold SQL: their contents are kept,
   each delimiter ends a statement, and template interpolations are blanked.
3. **Rows and dynamic SQL are read too.** A PL/pgSQL row variable, meaning a
   `%ROWTYPE` or table-typed declaration, a record filled by `SELECT *`,
   `RETURNING *` or `alias.*` from a retired table, or a row-typed argument,
   reads a retired column through `name.column`, which no FROM item resolves.
   It is reported as `row-variable`. A record filled from a column list
   carries only the names that list gives, so a field aliased `AS profile_id`
   from another table's value is not a read, and neither is a target such as
   `INTO NEW.author_user_id`. The statement an `EXECUTE` runs, as far as
   literals spell it (a `format()` template with its literal arguments put in
   place of `%s`, `%I` and `%L`, or a plain or concatenated literal), is
   scanned as SQL and reported as `dynamic-sql`.
4. **`scripts/cms/verify-local.mjs` joins the Release 12 retirement list.** Its
   seed query's `profile` CTE (line 251) selects `profiles.role` and then
   reads only the email. The bare-column rule found it. It runs only as
   `cms:local:verify`, not in CI; the contract release drops `role` from that
   select in the same change as the column, or the script fails with 42703.
5. **The live-reader scan reads every schema and both languages.** It reads
   every `sql` and `plpgsql` function and procedure outside `pg_catalog`,
   `information_schema` and the toast and temporary schemas, except those an
   extension owns, and
   asserts that `authz`, `document_cutover`, `platform`, `private`, `public`
   and `tenant_guard` are among the schemas read.
6. **The retired set is matched by exact signature.** `RETIRED_FOR_CONTRACT_DROP`
   holds the 16 signatures as `schema.name(argument types)`. It held schema
   and name, so a retired function whose live signature changed stayed
   outside the live scan, while the contract's `DROP FUNCTION`, which names
   the signature, would miss it. The suite also asserts that each of the 16
   signatures exists, so a changed signature fails it while the new one is
   scanned as live, and that nothing outside them depends on or calls one.
7. **The column dependents are listed.** `COLUMN_DEPENDENTS` is every object
   `pg_depend` records against one of the four columns: their own keys,
   constraints, indexes and default, which go with the column in a drop
   without CASCADE. A new view, policy, trigger, routine or foreign key on one
   of them would refuse the drop, and changes the list.
8. **PLAN:1013's foreign-key half is pinned as unmet.** PLAN:1013 asks that no
   column named `missionary_id` point at `profiles`. Five still do (`donors`,
   `follower_requests`, `follows`, `missionary_tasks` and `posts`); they move
   to the assignment in their own expand and contract (B11, Release 13).
   `PROFILE_KEYED_MISSIONARY_IDS` lists them, and the list may only shrink.
9. **The rehearsal drops what Release 12 drops, then runs what survives.** In
   one rolled-back transaction it plants a hidden SQL reader, drops the 16
   signatures and then the four columns with `RESTRICT`, and recompiles every
   `LANGUAGE sql` routine server-side with `check_function_bodies` on. The
   planted reader must be the only one that fails, and with 42703. It then
   runs the five paths it already ran and a claim redemption, the path through
   `private.login_party` that probe s10 broke.
10. **G7: a migrate job without its database fails.** The file opens with
    `it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", …)`.
    Without it, a migrate job whose `TENANT_GUARD_IT_ADMIN_DATABASE_URL` was
    missing skipped all ten cases and passed.

## Frozen assertions kept and replaced (D-18)

| Before                                                                                                                                                                                                                                                                                                                                                   | After                                                                                                                                                                                                                                                                                                                                                                                                                                          | CI job                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Scanner unit, "finds an unqualified retired column in a statement that names only the retired tables, and leaves other tables' columns, parameters, aliases and strings alone": three multi-table statements (`missionaries` with `notification_queue`, `donors` with `eve_ai_settings_grants`, `profiles` with `donors`) were asserted to be no finding | The three are ambiguous between a retired column and a kept one, and are now reported (decision 1). The case keeps its single-table and negative lines and drops "other tables' columns" from its title. The describe block "resolves a bare retired column in a multi-table statement against the catalog's column sets" adds six cases: s10 and A4-P8 exactly, ambiguity, correlated subqueries, true negatives, row variables and `EXECUTE` | `ci.yml` `test-unit`                             |
| Realstack, "no live function or missionaries trigger outside the 16 retired for the contract drop names a dropped column": four schemas, `plpgsql` and `sql`, the retired set by name                                                                                                                                                                    | "… outside the 16 signatures retired for the contract drop names a dropped column, in any schema, and each retired signature exists exactly" (decisions 5 and 6), and "the scan sees a planted hidden reader in each form the drop would break silently" (s10 in `private`, `%ROWTYPE` in `platform`, `EXECUTE format()` in `document_cutover`)                                                                                                | `ci-integration.yml` `migrate-program-2675-2679` |
| Realstack, "in one rolled-back transaction: … the four columns drop without CASCADE, and a new login, … and private.accept_worker_invitation all still work"                                                                                                                                                                                             | "… the 16 retired signatures and then the four columns drop without CASCADE, every SQL routine but a planted hidden reader still compiles, and … a claim redemption all still work" (decision 9). Every earlier assertion in the case is kept                                                                                                                                                                                                  | `ci-integration.yml` `migrate-program-2675-2679` |
| None                                                                                                                                                                                                                                                                                                                                                     | Added: the column dependents (decision 7), PLAN:1013's foreign-key half (decision 8), the retired signatures' callers and dependents (decision 6) and the G7 guard (decision 10)                                                                                                                                                                                                                                                               | `ci-integration.yml` `migrate-program-2675-2679` |

Kept unchanged: the preflight's place in the migration's transaction, the two
review N2 refusal cases, and the trigger-function case (no trigger on
`donors`, `missionaries` or `profiles` reads a dropped column through `NEW` or
`OLD`).
