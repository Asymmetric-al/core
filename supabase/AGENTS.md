# Supabase Workflow Rules

**Name:** `supabase-workflow-rules`
**Purpose:** Guardrails for schema migrations, tenant RLS and grants, and demo seed data in this repo.

## Agent skills (Supabase)

When changing schema, RLS, Auth-related SQL, Storage policies, or Supabase CLI/MCP behavior, load **`docs/ai/skills/supabase/SKILL.md`** (platform-wide Supabase guidance). For Postgres performance and RLS cost, use **`docs/ai/skills/supabase-postgres-best-practices/SKILL.md`**. For Next.js App Router + Supabase Auth only, use **`docs/ai/skills/nextjs-supabase-auth/SKILL.md`**.

To refresh the vendored Supabase skills from [supabase/agent-skills](https://skills.sh/supabase/agent-skills), follow the reviewed procedure in `docs/ai/rules/agent-skill-routing.md`: a targeted import with the pinned Skills CLI from a reviewed checkout, then `bun run skills:refresh-upstream --only=supabase/agent-skills`, then `bun run skills:sync` and `bun run skills:verify`.

## Triggers

Use this doc when a task touches:

- `supabase/migrations/*.sql`
- `supabase/seed.sql`
- local/hosted Supabase apply or seed flows
- RLS, policy or grant changes

## Workflow Steps

1. Confirm schema source-of-truth from `supabase/migrations/*.sql`. For a function addition, replacement or drop, record its exact EXECUTE grants in a new work-package fragment as described in `docs/security/function-execute-grants/README.md`.
2. Keep `supabase/seed.sql` deterministic and idempotent.
3. Ensure seed data satisfies relational constraints and required columns.
4. Keep secrets out of SQL and docs (env vars only).
5. Tenant tables keep RLS enabled and forced, with tenant-scoped policies; `anon` and `PUBLIC` get no reads. Making any read public needs a new owner ruling (`docs/security/tenant-read-floor.md`). Every policy for signed-in users on a tenant table requires `tenant_id = (SELECT authz.current_tenant_id())` plus its role-class or own-row condition, each helper call a whole sub-select, such as `(SELECT authz.assignment_is('staff'))`, and no helper given a column of the row. `authz.current_tenant_id()` returns the tenant the request's `x-asym-tenant` header names only when the request's one assignment resolves there; it reads no token claim. Write a policy that has no tenant condition only as a reviewed entry in `docs/security/tenant-policy-exceptions.json`; the catalog gate enforces both (`docs/security/tenant-guard.md`, CI gates). No-JWT server work that must stay inside one tenant uses `withTenant` (`docs/security/tenant-guard.md`). Tenant commands, worker entry points, platform commands and their `public` wrappers follow "Command lane" in the same document.
6. New objects in `public` get no default grant: `postgres`'s default privileges there grant nothing to `anon` or `authenticated` (`20261117034926`), and a function `postgres` or `tenant_guard` creates in any schema starts without EXECUTE for `PUBLIC` (`20270320010000`). Revoke by name all the same; `ALTER DEFAULT PRIVILEGES IN SCHEMA … REVOKE … FROM PUBLIC` does nothing. Each migration grants exactly what it needs, by name, and a table grant to either role needs a policy that admits it; the catalog gate fails one that none admits.
7. Run migration + seed + count checks before finalizing. CI (`.github/workflows/ci-integration.yml`) also runs `node scripts/verify/supabase-migrations.mjs` (`bun run verify:supabase-migrations`; needs `DATABASE_URL` for a disposable Postgres), which applies the migrations, refuses any index they leave invalid in a schema they own, and runs the tenant RLS catalog gate: every tenant table in `public`, `authz`, `private` and `platform` needs RLS enabled and forced plus a policy or a reviewed entry in `docs/security/rls-deny-by-default-exceptions.json`, every request-callable `SECURITY DEFINER` function in a request-USAGE schema must call an approved caller-resolution helper or be listed in `docs/security/definer-caller-check-exceptions.json`, and every request-role `storage.objects` policy must constrain `bucket_id` to literal bucket names and bind a path segment to `authz.caller_tenant_ids()`. The CMS check verifies role privileges, ownership and organization keys during replay and after Payload migrations.
8. A new migration takes no long lock on a large table, or carries a reviewed header, and bounds every wait for a lock: see "Locks on large tables" below. One that runs its own `BEGIN ... COMMIT` names its recovery in a "Recovery." paragraph in its header (`docs/ops/release-job.md`, "If the migration committed but its ledger row is missing").
9. Name a function argument that carries a tenant id so that it ends in `_tenant_id` (`p_tenant_id`). The generated types read a tenant id from its name: one that ends in `_tenant_id`, or is exactly `p_tenant` or `target_tenant`, stays non-null, except in the functions `scripts/db/sql-argument-rules.mts` lists as accepting a null tenant, each with what null means there. Every other argument accepts null, so a tenant id under another name (`p_tenant_uuid`, `p_org_id`) would too. `tests/unit/packages/database/rpc-args-compiler.test.ts` fails on a new argument name that mentions a tenant or an organization until it is decided.

## Keep the running release working

CI and the preflight run `bun run verify:migration-expand-only` on new forward migrations. Ship additions first. Wait until the running release has stopped using an object or privilege before removing it. Each finding names the file, line and object.

- The check flags dropping a table, column, function, trigger, index, policy, view, materialized view, type, sequence or schema, renaming through `ALTER TABLE`, or changing a column's type. It checks **every** index drop because the drop does not say whether a running `ON CONFLICT` needs the index.
- It also flags revoking function `EXECUTE` from `authenticated` or `service_role`, or revoking table (including column), sequence or schema privileges from `anon` (public calls), `authenticated` (signed-in requests), `service_role` (server jobs), `tenant_guard` (tenant commands), `postgres` (definer functions and triggers) or `cms_runtime` (Payload reads and writes). Revoking from `PUBLIC` alone does not trigger it.

For a trigger, index, policy, view, materialized view, type, sequence or schema, a drop can follow an unconditional creation of a new object or precede a matching creation in the same file and transaction. A cascading drop or object revoke needs review even if the name or privilege returns. Recreating a schema, for example, leaves its contents gone.

- Triggers and policies must match on the same table. An index takes its table's schema. Its table, uniqueness, keys and predicate must match every possible earlier build, including conditional builds in dollar-quoted `DO` blocks. Changed definitions and predicates with masked string literals need review.
- A new table, view, materialized view, sequence or schema can set its initial grants. Dropping and rebuilding a view removes its grants. Restore the known access on the rebuilt relation before committing, including grants made across its schema, column privileges and grant options. Use explicit grants to the same roles. A known view with no clear grant history, an explicit owner change, a changed creating role or uncertain default privileges needs review.
- A grant **before** a revoke does not restore access, even when bracketing a function ownership transfer. `IF NOT EXISTS`, skipped branches and a rolled-back restoration prove nothing. A commit inside a standalone `DO` also ends the window to restore access. Only a definite rollback discards the changes it covers.
- One pair needs no header: a schema privilege (`USAGE` or `CREATE`) on a non-platform schema granted inside a transaction to a non-`postgres` role that did not hold or own it when the transaction began, then revoked from that role on that schema in the same transaction, without `CASCADE` and without revoking more than was granted. The role ends the transaction as it began. The check reads the earlier migrations and the file's earlier transactions to know what the role held, counts a conditional grant, a default-privileges grant, or schema ownership (`CREATE SCHEMA ... AUTHORIZATION` / `ALTER SCHEMA ... OWNER TO`) as held, and never waives `postgres` or platform-managed schemas (`public`, `auth`, `storage`, `extensions`, `graphql`, `graphql_public`, `realtime`, `vault`, `supabase_migrations`, `net`, `supabase_functions`). A table, column, sequence or function privilege pair is still reported, because default privileges the migrations do not show may already have granted it.

The check reads direct commands and simple dollar-quoted `DO` blocks. It retains possible earlier definitions and grants even when a branch may have skipped them or a later migration may have retired them. Review dynamic SQL, calls, changes of search path, role inheritance and the meaning of replacement definitions by hand.

Use a leading comment `-- CONTRACT-MIGRATION: after-release=<N> issue=AL-####` for a later contract or `-- EXPAND-EXCEPTION: <reason> issue=AL-####` to explain why the running release still works. A header does not hide a finding: the check still finds every destructive statement in the file and prints each one with its line, marked waived, under the header line, so the reviewer can confirm the reason is true of each. A finding in a file without a header fails the check. The separate lock check below still applies.

## Locks on large tables

The tables in `LARGE_TABLES` (`scripts/lib/migration-locks.mjs`, each with the reason it grows, in `public`, `private` and `authz`) hold enough rows that a migration which locks or rewrites one can stop giving, posting or receipting while it runs. `node scripts/verify/migration-expand-only.mjs` (CI's step "Check new migrations are expand-only", and the preflight) fails a new forward migration that does any of the following to a listed table the same file did not create, and names the file, the line, the kind, the table and both ways out:

- builds an index without `CONCURRENTLY`, at top level or in a `DO` block;
- adds a foreign key or a `CHECK` without `NOT VALID`, a column with an inline `CHECK`, or a column with a default and an inline `REFERENCES`; a foreign key is judged on the table it references as well, because validating it locks that table for the scan of the other, unless the same file created the table that holds the key;
- adds a `UNIQUE` or `PRIMARY KEY` constraint that builds its own index, or an exclusion constraint;
- runs `SET NOT NULL` without a named `CHECK (column IS NOT NULL)` on that table and column, validated before the command in this or an earlier migration and still present after it;
- adds a column with a default that is neither a constant nor `now()` or one of its stable equivalents, a serial or identity column, or a stored generated column;
- runs `UPDATE`, `DELETE` or `MERGE`, or an `INSERT` that takes its rows from a query or carries `ON CONFLICT ... DO UPDATE`, at top level or in a `DO` block (`INSERT ... VALUES` of literal rows with `DO NOTHING` or no conflict clause is free). A function body runs when it is called: where the same file defines a function and then calls it at top level (`SELECT`, `CALL`, or `PERFORM` in a `DO` block), its body is judged as if it ran there; a function an earlier migration defines is not judged;
- runs dynamic SQL (`EXECUTE`) in a `DO` block whose text names a listed table anywhere ("dynamic statement names a large table"), coarse on purpose, because the check cannot read the statement;
- takes `LOCK TABLE`, runs `REINDEX` without `CONCURRENTLY`, or rewrites the table with `CLUSTER`, `VACUUM FULL`, `SET LOGGED`, `SET UNLOGGED` or `ALTER COLUMN ... TYPE` (which also needs its expand-only exception); a `REINDEX INDEX` of an index the same file did not build, a `REINDEX SCHEMA` or `DATABASE` that covers a listed table, a bare `CLUSTER` and a `VACUUM FULL` with no table fail whatever their tables, because the file does not name them;
- rebuilds an index concurrently inside a transaction, or builds an index concurrently in a file that opens a transaction, that holds any other statement but one `DROP INDEX CONCURRENTLY IF EXISTS` of the same index before it, or with `IF NOT EXISTS` and no such drop.

A guarded `CREATE TABLE IF NOT EXISTS` cannot prove the table is new, even for an unlisted child referencing a listed parent. A conditional command or a call that might be skipped cannot establish a check for later statements. A rollback undoes the evidence it covers. A modifying `WITH` clause is checked separately from the main statement, including `MERGE`. For calls with several possible overloads the check reads each plausible body, so a type-specific call can need review even when one overload is safe.

The safe forms:

- An index: `CREATE INDEX CONCURRENTLY` in a file of its own with no `BEGIN`, preceded only by `DROP INDEX CONCURRENTLY IF EXISTS` of the same index. A concurrent build commits on its own, and one that fails leaves an invalid index, which `IF NOT EXISTS` would keep; the drop clears it when the file runs again (`docs/ops/release-job.md`, step **Migrate**). The pinned CLI treats both as statements it may not pipeline with the rest of a file. The expand-only check accepts this two-statement retry for a new index name absent from earlier migrations. A concurrent drop of a previously named index needs its own expand-only review because it commits before the build.
- A foreign key or check: add it `NOT VALID`, then `VALIDATE CONSTRAINT` in a later migration. A unique key or primary key: build its index as above, then `ADD CONSTRAINT ... UNIQUE USING INDEX` in a later migration; `PRIMARY KEY USING INDEX` only on columns already `NOT NULL` or behind a validated `CHECK (column IS NOT NULL)`, because otherwise it reads every row under lock, as `SET NOT NULL` does.
- `NOT NULL`: only behind a validated check. Add `CHECK (column IS NOT NULL) NOT VALID`, validate it in a later migration, then `SET NOT NULL`.
- A new column: no default, or a constant one. A new type for a column: add a column of the new type, fill it from a job, move readers to it, and drop the old one in a later contract migration.
- A rebuilt index: `REINDEX ... CONCURRENTLY` in a file of its own with no `BEGIN`. `LOCK TABLE`, `CLUSTER`, `VACUUM FULL` and a change of persistence have no safe form in a migration: leave them out.
- Changing rows: backfill or prune in keyed batches from a job, never in the migration.

A reviewed exception starts the file with `-- LOCK-REVIEWED: issue=AL-#### <reason>` among the comment lines before the first statement. A header without the issue key or the reason does not count, and the check says why. One header covers the whole file: the check prints every finding it excused, marked as reviewed, its reason must be true of each of them, and the reviewer reads that list. Until the production rebuild the honest reason is that the table is empty until then; after the rebuild a reviewer refuses that reason. The header excuses this check only: `CONTRACT-MIGRATION` and `EXPAND-EXCEPTION` do not stand in for it, nor it for them. The check judges only new migrations, never the existing chain.

What the check does not see, so the reviewer reads for it: a listed table renamed earlier in the same file (the rename itself needs `EXPAND-EXCEPTION`); the body of a function an earlier migration defines, or of one whose body is a quoted string rather than dollar-quoted or `BEGIN ATOMIC`; a call it does not follow, because an unqualified name is read as `public` whatever the search path, and only a statement that starts with `SELECT`, `CALL`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` or `VALUES`, or a `DO` block, is read for calls (not `CREATE TABLE ... AS`, a column default, an index expression, or a trigger the file's writes fire); `EXPLAIN ANALYZE` of a write; `ATTACH PARTITION`; and `PRIMARY KEY USING INDEX`, which it passes whether or not the columns are proven `NOT NULL`. It errs the other way on a default it cannot prove constant, such as `now() AT TIME ZONE 'utc'`, which it reports although PostgreSQL adds it without a rewrite.

A table that holds a foreign key to `public.donors` or `public.posted_gifts` gets rows as donors and gifts arrive. `tests/unit/scripts/migration-lock-check.test.ts` reads every forward migration (top level and `DO` blocks) and fails when such a table is neither in `LARGE_TABLES` nor named in its `SMALL_DONOR_AND_GIFT_CHILDREN` with why it stays small: a new child table is listed in the pull request that creates it. The test does not find a new table that grows with messages, imports or audit without such a key: list it by hand.

### Bounding lock waits

The release job (`supabase db push`) sets no `lock_timeout`, no migration sets one for a role or the database, and PostgreSQL's default is `0`, no limit. A statement without its own bound that waits for a lock waits as long as it takes, and every reader and writer of the table queues behind it while it waits. `bun run verify:migration-file-rules` (`scripts/verify/migration-file-rules.mjs`, in CI's integrity job beside the expand-only check, and in the preflight) fails a forward migration newer than its cut-off (`RULES_CUTOFF`, `20270356010000`) in which a statement runs with no `lock_timeout` of at most five seconds in force. Start each transaction with `SET LOCAL lock_timeout = '5s'`; outside a transaction, `SET lock_timeout = '5s'` before the first statement. A `SET LOCAL` outside a transaction sets nothing and does not count, nor does a value of `0`, a `RESET`, or a `SET` after the first statement it should cover. Concurrent index builds and drops (whose wait blocks no reader or writer) and a schema-cache `NOTIFY` or `pg_notify` are not judged. Set `lock_timeout` at top level: `DISCARD ALL`, `set_config('lock_timeout', ...)`, and `DO` blocks that touch `lock_timeout` end the gate's active bound. The bound limits the stall a waiting migration causes to five seconds; it does not shorten how long a granted lock is held. The same gate requires the "Recovery." paragraph of every such file that runs its own `BEGIN ... COMMIT` (step 8 above).

After the migrations run, the replay (`scripts/verify/supabase-migrations.mjs`) and the release job's gates refuse any index left invalid in a schema the migrations own (`scripts/lib/invalid-indexes.mjs`; the platform's own schemas, `EXCLUDED_SCHEMA_PATTERN`, are left out, as the name-collision gate leaves them out).

## Database collation

Both hosted Supabase databases (`development` and `preview`) sort and case-fold text with ICU locale `en-US` and `LC_COLLATE` / `LC_CTYPE` `en_US.UTF-8` (`datlocprovider = 'i'`, `datlocale = 'en-US'`, `datcollate = 'en_US.UTF-8'`, `datctype = 'en_US.UTF-8'`). Read the live setting on any project with:

```sql
SELECT datlocprovider, coalesce(datlocale, '') AS datlocale, datcollate, datctype
FROM pg_catalog.pg_database
WHERE datname = pg_catalog.current_database();
```

Every disposable migration-replay or test database must match hosted so CI and local runs see the same text order and case folding:

- Creating a database on an existing server: `CREATE DATABASE <name> TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8';`
- Initializing a fresh cluster or Docker Postgres container: `initdb --locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8` (for Docker, `POSTGRES_INITDB_ARGS="--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8"`).

Suites that create their own databases with a plain `CREATE DATABASE` (such as the CMS clean baseline and release schema-fingerprint suites) require a server initialized like hosted (the second option) so `template0` and newly created databases inherit ICU `en-US`.

`scripts/verify/supabase-migrations.mjs` refuses to run on a target database whose collation does not match hosted. In tests that compare catalog-ordered text against a code-point literal list, add an explicit `COLLATE "C"` or sort in TypeScript.

## Demo dataset

- Seed file: `supabase/seed.sql`
  - Resets and reseeds public app tables deterministically.
  - Creates two tenants: the demo organization, which holds the demo dataset, and a second organization (`00000000-0000-0000-0000-000000000002`) as a fixture with no business data, so every suite and the seeded application have two tenants (AL-2675).
  - Creates the profile identities counted in `supabase/seed-expectations.json`, each tied to one auth user: the demo owner, the second organization's administrator, one donor with a donor membership in both organizations, the demo organization's Member Care worker (one `staff:member_care` row, not an administrator), and the fixture field worker Sam Ortiz (`field-worker@partners.test`, AL-2678), who holds a missionary membership in both organizations and a ministry assignment in each whose id differs from his profile id.
  - Owns every `authz.memberships` row. Memberships, not `profiles.role` or `profiles.tenant_id`, are the only authority; the profile columns keep their pre-WP2a values for comparison only. No staff row has the member-care sub-role unless a fixture needs it.
  - Seeds all public app-facing tables, including `campaigns`, `notification_queue`, and `pledge_charge_attempts`.
- Seed counts: `supabase/seed-expectations.json` lists the row counts the seed must produce. CI's `migrate` job checks them after seeding (`node scripts/verify/seed-counts.mjs`), which fails and reports the count it found. A change to the seed updates that file in the same change; the workflow does not change.
- Historical: `supabase/migrations/20260216153000_demo_readonly_rls.sql` (February 2026) granted public `SELECT` on demo-visible tables and revoked anon/authenticated writes. Later migrations superseded that posture: `20261025120800_close_public_reads_tenant_scope.sql` (#2312) removed the public reads, and some tables now accept authenticated own-row writes. Do not reintroduce public reads.

## Reset rule

A database records whether it is `disposable`, `shared` or `production` (plan 7.5, `platform.environment`). Every reset and reseed refuses a database not marked `disposable`, and a database with no marker counts as not disposable. `bun run supabase -- db reset` checks the target first (`--local`, the `--db-url` value, or the linked project, whose marker it reads through `db query --linked`) and has no override flag. Elsewhere, "repair" means forward migrations, never a reset.

The migration writes `disposable` only on a database whose profiles, donors and donations are empty, so a local stack that predates the marker, or that held data when the marker migration ran, has none and every reset refuses it. Recover it once by recreating it from source: `bun run supabase -- stop --no-backup` (this deletes that stack's data), then `bun run supabase -- start`. The one-off first rebuild of a hosted database is a named step of the release job, never a local command.

## Commands

- Local migrations + seed:
  - `bun run supabase -- db reset --local`
  - `bash ./scripts/seed-demo.sh local`
- Hosted migrations: only the release job migrates a hosted database
  (`.github/workflows/release.yml`; a push to `production`, or its dispatched
  `release` operation). See `docs/ops/release-job.md`. `bun run db:migrate:hosted`
  refuses, and no application environment holds a migration connection string.
- Always go through `bun run supabase --`: `scripts/supabase-cli.mjs` uses a global CLI only when its
  version equals the repository pin and otherwise runs the pinned version.
- Hosted seed: retired. `bash ./scripts/seed-demo.sh hosted` always refuses,
  because `supabase/seed.sql` deletes every organization's rows. A hosted
  database is seeded only by the release job's one-off first rebuild
  (`docs/ops/release-job.md`).
- Generated types: after a migration that changes `public`, run `bun run db:types` (needs Docker) and commit
  `packages/database/types/supabase.generated.ts`. `bun run db:types --check` fails when the committed file is
  stale; the required `local-supabase` job runs it in the merge queue (#3298).
- Row-count verification:
  - `bash ./scripts/seed-demo.sh verify`

## Checklist

- [ ] `supabase/seed.sql` is deterministic and idempotent
- [ ] The seed owns every `authz.memberships` row
- [ ] FK graph is valid (no orphaned references)
- [ ] `supabase/seed-expectations.json` matches the seed's row counts
- [ ] No `anon`/`PUBLIC` reads on tenant tables; RLS enabled and forced, with a policy or a reviewed deny-by-default entry
- [ ] Every request-callable `SECURITY DEFINER` function in a request-USAGE schema calls an approved caller-resolution helper or is listed in `docs/security/definer-caller-check-exceptions.json`
- [ ] Every request-role `storage.objects` policy constrains `bucket_id` to literal bucket name(s) and binds a path segment to `authz.caller_tenant_ids()`
- [ ] Internal tables are not exposed
- [ ] No secrets are committed in SQL/docs/scripts
- [ ] A new migration takes no long lock on a listed large table, or carries a reviewed `LOCK-REVIEWED` header
- [ ] A new table with a foreign key to `public.donors` or `public.posted_gifts` is in `LARGE_TABLES` or named small with its reason
- [ ] A new migration bounds its lock waits (`lock_timeout` of at most 5s), and one that runs its own transaction carries its "Recovery." paragraph (`bun run verify:migration-file-rules`)
