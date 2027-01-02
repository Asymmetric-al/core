# Shared development migrations

**Status: closed.** No workflow runs this path, and it refuses to start until
the changes in [Before it can open](#before-it-can-open) have landed. Until then
the [release job](./release-job.md) alone migrates shared development, because
production still reads that database.

WP11 gives production a database of its own. The production release then stops
migrating shared development (`pnmlrbgjiqzzsthsoikm`), and
`scripts/release/shared-development.mjs` takes over. It answers the question the
plan left open: what migrates development after that move (council record C.8,
reservation 7).

## What it does

The path repairs forward only ([ADR-0226](../adr/0226-one-release-job-environment-marker-and-repair-not-reset.md),
decision 6). It calls the release job's own functions, so there is no second copy
of the migration logic.

| Step      | What it does                                                                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`   | Reads only. Checks the target, marker, heads and both ledgers, runs the release preflight, and asks the Site presentation sweep whether it accepts the target.                |
| `migrate` | Repeats `check`, then runs the release job's migrate step, the catalog gates and the schema fingerprint against the replay, and records both heads. It reads the marker last. |

The migrate step includes the Core surface hosts, the two CMS role passwords,
Payload's migrations and the Site presentation sweep. The gates run before the
heads are recorded, in one process, so a failed gate never records a head.

There is no step to reset, rebuild, seed, move the marker, deploy or promote.

## What it refuses

Before it connects:

- a repository that names no production project of its own, or whose production
  release may still migrate this project
- any address but the `postgres` login of the development project, over
  `sslmode=verify-full`, with one valid CA certificate
- inputs of the release job or the production bootstrap in the same environment
- a missing host entry for `shared-development`, or one that uses production's
  names
- for `migrate`, a wrong confirmation, or a replay fingerprint that is missing,
  empty or of another version

Before it writes:

- any marker but `shared`, including none
- a missing recorded head
- a ledger that is out of order, or that holds migrations this commit lacks
- a Site presentation sweep that does not accept this target
- everything the release preflight refuses, such as open default privileges or a
  login with a published password

## Inputs

| Variable                                   | Value                                                               |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `RELEASE_DEVELOPMENT_DATABASE_URL`         | The project's `postgres` login, session pooler, `verify-full`       |
| `RELEASE_DEVELOPMENT_DATABASE_SSL_CA`      | The project's CA certificate (PEM)                                  |
| `RELEASE_DEVELOPMENT_CMS_OWNER_PASSWORD`   | The `cms_owner` password                                            |
| `RELEASE_DEVELOPMENT_CMS_RUNTIME_PASSWORD` | The `cms_runtime` password                                          |
| `RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT`   | `migrate` only: the fingerprint file of a replay of the same commit |
| `RELEASE_DEVELOPMENT_CONFIRMATION`         | `migrate` only: `migrate pnmlrbgjiqzzsthsoikm`                      |

The project is fixed in source and is not an input. The confirmation guards
against a mistake. It is not the owner's approval, which the workflow's protected
environment must hold.

## Before it can open

All of these are reviewed changes, made only after production's applications read
their own database:

1. `PRODUCTION_CANDIDATE_PROJECT_REF` names production's project.
2. The `production` release environment forbids the development project, so one
   job migrates each database. Naming the candidate also makes both release
   environments refuse it, so the same promotion change admits it to
   `production`.
3. Verify that the Site presentation sweep admits the selected development project with its runtime login. The sweep uses the same cutover checks as the migration command and refuses loopback connections.
4. `scripts/release/core-surface-hosts.json` has a `shared-development` entry
   with development's own names. The first run moves the table from production's
   names, and links already mailed on those names stop working for this database
   ([the Core surface hosts](./release-job.md#the-core-surface-hosts)).
5. A workflow runs the path, with secrets of its own, a protected environment
   for the owner's approval, one run at a time, and a fresh hosted-defaults
   replay of the same commit.

## If it stops

Nothing was reset, seeded or deployed, and the marker was not moved. Migrations
that had already committed stay applied, and both ledgers record them.

Messages from the shared code may name the release workflow. Do not dispatch it:
it serves another database. Fix the cause, run `check`, then run `migrate` again.
It resumes at the first migration the ledger does not hold. If a migration
committed without its ledger row, follow
[the ledger repair](./release-job.md#if-the-migration-committed-but-its-ledger-row-is-missing).

Stop and consult the owner if the marker is not `shared` or a head is missing.
