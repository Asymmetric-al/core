# Scripts Workflow Rules

**Name:** `scripts-workflow-rules`
**Purpose:** Rules for operational scripts that apply migrations, seed demo data, verify seeded integrity, and maintain the agent-instruction system.

## Triggers

Use this doc when editing or running:

- `scripts/seed-demo.sh`
- package scripts related to database migration/seed/verification
- shell automation that touches Supabase data
- agent-skill sync or verify scripts (`scripts/sync-agent-skills.mjs`, `scripts/verify-skills-sync.mjs`)

## Workflow Steps

1. Keep scripts non-interactive and safe-by-default.
2. Require explicit env vars for hosted operations.
3. Never print secrets or embed credentials in script output.
4. Validate project targeting before hosted writes.
5. Provide a verification command with explicit row-count checks.
6. Prefer Bun/Node with `node:path`, `node:fs`, argument arrays, and `shell: false` for new or changed maintenance tooling. Avoid Bash-only canonical workflows, hardcoded `/tmp`, `sed -i`, and symlink-only designs.
   TypeScript (`.ts`, `.mts`) under `scripts/`, except the factory pack, compiles in `bun run typecheck` through `scripts/tsconfig.json`.
   A script that tests or other scripts import runs its command only under `if (invokedDirectly(import.meta.url))` from `scripts/lib/invoked-directly.mjs`, never its own comparison with `process.argv[1]` or `import.meta.main`: those exit 0 without running when started through a symlink or on a runtime without `import.meta.main`. The helper compares real paths and answers false under `node -e`; `tests/unit/scripts/invoked-directly.test.ts` holds this for `scripts/` and `tooling/` and lists the exceptions with a reason each.
7. `bun run skills:sync` **mutates** generated mirrors. `bun run skills:verify` **must not** change the working tree.

## Reset and reseed rule

Every script that resets or reseeds a database reads its environment marker first and refuses anything not marked `disposable` (plan 7.5): `scripts/lib/environment-marker.mjs` (`requireDisposableDatabase`), `node scripts/db/require-disposable-database.mjs --local | --url-env NAME` for shell scripts, and the reset guard inside `scripts/supabase-cli.mjs` for every `bun run supabase -- db reset`. A database with no marker, or whose marker cannot be read, is refused, and there is no override flag. A local stack without a marker is recovered once with `bun run supabase -- stop --no-backup` and `bun run supabase -- start` (see `supabase/AGENTS.md`, "Reset rule").

One check judges every address that the shared `psql` builders take (review L2), and four files under `scripts/` start `psql` (reviews M4 and N6; `scripts/verify/stripe-data-pipeline.mjs` retired under W8-R6 / D-15 O-4). The check is `databaseUrlProblem` in `packages/env/src/database-url.mjs`: it refuses a shape libpq would read otherwise, a host that is not an exact loopback form or lower-case labels joined by dots, any routing override and any query key off its one allowlist. `isLoopbackDatabaseUrl` (re-exported by `scripts/lib/psql.mjs`) is the only test that an address names this machine, and it calls that check. Three of the four build a `psql` connection from an address; each refuses what the check refuses, and drops every ambient `PG*` setting but one shared list beside the check, `KEPT_AMBIENT_LIBPQ_ENV` (`PGPASSWORD` and `PGSSLROOTCERT`, review M3; `scripts/lib/psql.mjs` keeps `PGPASSWORD` alone, review N5): `scripts/lib/psql.mjs` (`runPsqlQuery` or `spawnPsql`: the parsed parts as libpq keywords, `-X` and the password in `PGPASSWORD`; `psqlConnection` builds them, starts nothing and is exported for its tests and for every test that starts `psql`, which takes no address among its arguments (AL-2674, `tests/unit/scripts/psql-inventory.test.ts`), never for a script to spawn `psql` with, since that would skip the version floor), which the environment marker, the local-database helper, the migration verifier, the field-policy and catalog gates and seed verify use; `scripts/release/lib/postgres.mjs`, the release job's own SQL, through `PG*` variables built from the parsed address; and `scripts/cms/lib/postgres.mjs`, the CMS runner, the same way. All three require exactly one `sslmode=verify-full` in every non-loopback address; an ambient setting cannot supply it. Before any of the three starts `psql` on a hosted address, which takes `PGREQUIREAUTH`, it runs `psql --version` through `requirePsqlHonoursRequireAuth` in `scripts/lib/psql.mjs` and stops below version 16 (reviews M3 and N6); the release job also calls it at the start of every hosted step. The other starts `psql` outside that seam: `scripts/verify/backup-restore-proof.mjs` runs `psql`, `pg_dump`, `pg_dumpall` and `pg_restore` inside Docker containers it starts; only the two dumps take an address, which must name this machine and goes through `psqlConnection` (AL-2683). `scripts/document-cutover/assess-document-cutover.ts` starts no `psql`: it judges its address with a check of its own and connects through node-postgres (also left as it is). Shell scripts reach the first builder through `node scripts/lib/local-database.mjs admit|psql <ENV_VARIABLE>`.

## Seed script

- `scripts/seed-demo.sh`
  - `local`: runs `bun run supabase -- db reset --local` (migrations + seed).
  - `hosted`: retired (WP0, audit finding NA-03). It always refuses and touches no database: `supabase/seed.sql` deletes every organization's rows before it reseeds. A hosted database is seeded only by the release job's one-off first rebuild (`docs/ops/release-job.md`).
  - `verify`: runs table row-count checks and the fixture identity check (the counts in `supabase/seed-expectations.json`) via SQL against a `SUPABASE_DB_URL` that `isLoopbackDatabaseUrl` admits, through the shared psql runner.

## Agent skill maintenance

- Canonical skills: `docs/ai/skills/*/SKILL.md`.
- Runtime trees: `.agents/skills/` holds generated copies of the canonical skills plus ecosystem-origin skills, which are owned there. `.cursor/skills/` and `.claude/skills/` are generated mirrors of that full set. Do not hand-edit a generated copy.
- Successful `skills:verify` leaves `git status` unchanged. Drift message: run `bun run skills:sync` and commit mirror updates.
- Overlayfs can reject skill-directory `rename` with `EXDEV`. Both skill scripts fall back to copy then remove only into an unoccupied destination, keep a complete backup before removing a live tree, and retain that backup when restoration fails. Canonical destinations must be real directories. Scanner adaptations must preserve execution, rendered JSX, and literal payloads.

## Core factory pack

- `scripts/archon-factory/` is the software factory that runs on the private factory VM: the Archon workflow pack, its installer and qualification scripts. Read `scripts/archon-factory/README.md`, `scripts/archon-factory/pack/README.md` and `docs/ops/archon-vm100-factory-runbook.md` before changing it.
- The trusted scripts under `pack/.shared/` decide admission, leases, publication and merge authority. Change them test-first (`tests/unit/scripts/archon-*.test.ts`), and never weaken a gate, hook, identity check or cleanup hold to make a run pass.
- A changed pack is a new release: it reaches the VM only through `installation/install.mjs`, as the runbook's Updates section describes.

## Checklist

- [ ] No script seeds or resets a hosted database; reset and reseed scripts refuse a database not marked `disposable`
- [ ] Script output avoids secrets
- [ ] Shell scripts fail fast (`set -euo pipefail`)
- [ ] Verification mode checks seeded table counts and the fixture identity counts
- [ ] Skill verify is non-mutating; skill sync is the write path
