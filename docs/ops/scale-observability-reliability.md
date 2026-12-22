# Scale, Observability, And Reliability Runbook

## Triggers

Use this runbook when a release changes production readiness, Sentry release
wiring, `/api/health`, backup/restore proof, Vercel deployment controls, or
Phase 11 reliability evidence.

Use it before shipping changes to `admin`, `donor`, or `missionary` that affect:

- Sentry runtime reporting or build-time source map upload.
- Release-health metadata exposed by `/api/health`.
- Vercel production readiness or ignored-build behavior.
- Backup/restore proof for database-owned operational data.
- Optional v2 providers, only after the owner explicitly selects the provider,
  scopes, secrets, rollback owner, and smoke-test path.

## Workflow Steps

1. Read the current phase handoff and relevant prior evidence before changing
   reliability surfaces.
2. Verify environment variable names by environment without printing values:
   `bun run verify:vercel-env-inventory`.
3. Prove Sentry release and source map behavior without printing token values:
   `bun run verify:sentry-release`.
4. Prove database backup/restore against disposable isolated targets:
   `bun run verify:backup-restore`. For Core's own schema, give it a migrated
   database ([below](#backup-and-restore-proof)).
5. Run the standard repo gate and production readiness gate listed in
   [docs/ci.md](../ci.md) and [docs/ops/deploy-checklist.md](./deploy-checklist.md).
6. Record the command results, target commit, and any blocked provider proof in
   a dated file under `docs/ops/phase-evidence/`.

## Runtime Health Contract

Each app exposes the shared health contract through
`@asym/api/health/app`:

- `GET /api/health` on `admin`, `donor`, and `missionary`.
- `status`: `ok` or `degraded`.
- `checks.supabase`: `ok` when the anonymous `profiles` read succeeds or the
  database refuses it with `42501` (no table grant). Both prove connectivity.
  Other errors return HTTP 503 with `status: degraded` and a sanitized summary.
- `observability.surface`: `admin`, `donor`, or `missionary`.
- `observability.release.commit`: first available release identifier from
  `VERCEL_GIT_COMMIT_SHA`, `SENTRY_RELEASE`, `GIT_SHA`, `GITHUB_SHA`, or
  `NEXT_PUBLIC_GIT_SHA`.
- `observability.release.ref`: first available ref from
  `VERCEL_GIT_COMMIT_REF`, `GIT_REF`, or `NEXT_PUBLIC_GIT_REF`.
- `observability.release.environment`: first available environment from
  `VERCEL_TARGET_ENV` or `VERCEL_ENV`.
- `observability.release.runtime`: first available runtime from `NEXT_RUNTIME`
  or `NODE_ENV`.
- `observability.supabaseLatencyMs`: Supabase probe latency, or `null` when
  `SKIP_ENV_VALIDATION=1` intentionally bypasses live env checks.

The production readiness verifier blocks when a health endpoint reports a
release commit that is neither `unknown` nor the target commit. Legacy
deployments with `unknown` continue to pass until redeployed with the Phase 11
health contract.

## Sentry Release And Source Maps

Runtime Sentry reporting and build-time source map upload are separate gates.

- `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` enable runtime reporting.
- `SENTRY_AUTH_TOKEN` is build-only and enables release creation plus source map
  upload through `withSentryConfig`.
- `SENTRY_AUTH_TOKEN` must never be printed, committed, or copied into evidence.
- When `SENTRY_AUTH_TOKEN` is absent, source map upload is disabled while release
  injection still uses the best available commit identifier.
- `SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_RELEASE` are optional build-time
  metadata overrides. Defaults remain `asymmetrical-4w` and
  `javascript-nextjs` unless the Sentry project changes.

Official references:

- [Sentry Next.js manual setup](https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/)
- [Vercel project configuration](https://vercel.com/docs/project-configuration)

## Backup And Restore Proof

`scripts/verify/backup-restore-proof.mjs` has two modes. Both use disposable
containers on this machine, and neither is the hosted rehearsal.

**Without arguments**, `bun run verify:backup-restore` starts two containers
from the pinned Postgres image, writes three probe rows to one, restores them
into the other with `pg_dump` and `pg_restore`, and compares the row count and
marker range. It shows that the tools work and nothing about Core's schema.

**With a database address**, it rehearses a restore of Core's own schema:

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/asymmetrical_test \
  bun run verify:backup-restore -- --database-url-env DATABASE_URL
```

It dumps that database, restores it into a new server with hosted's locale,
compares the two, removes the server and exits with a failure on any
difference. It compares:

- the schema fingerprint the release job uses
  (`scripts/release/schema-fingerprint.mjs`);
- every migration in both ledgers, and names each head;
- the number of rows in every table, those in `auth` and `storage` included.

It also lists the custom roles that can log in and have no password on the
restored server. A dump carries no role password, so these are the ones the
runbook below resets.

A restore writes three things in other words without changing their meaning, so
the comparison ignores them: an access list that spells out the owner's default,
brackets in an expression, and the order of a policy's roles. A change that only
regroups an expression would therefore not show. The text of a function must be
identical.

What it does not show: that the values in the rows are equal, that a sequence
continues at the right number, or that stored files come back.

The database must be one that `scripts/verify/supabase-migrations.mjs` made on
the pinned Postgres image. The local Supabase stack has extensions the plain
image lacks. CI runs the rehearsal on its migrated and seeded database, and
shows that a missing table, a missing row and a missing migration each fail it
(`tests/unit/acceptance/issue-2683`, in `migrate-program-2`). CI's replay
applies the migration files itself and leaves the Supabase ledger empty, so
that test fills the ledger as a hosted push does.

Rules:

- Never restore over production data.
- Never use a hosted connection string. The rehearsal refuses every address
  that is not on this machine.
- Keep proof output limited to container names, object and row counts, migration
  names, role names, the marker range, and whether production was touched.

## Restoring A Hosted Database

This is the procedure for a real loss. **It has not been rehearsed on a hosted
project.** The hosted rehearsal of
[plan section 8.5](../audits/core-crm-cms-database-target-architecture.md#85-backup-and-restore)
(WP10, #2683) needs point-in-time recovery and a disposable project, which cost
money, and the second copy of stored files, which is not built. Decisions D-15
(O-7), D-37 and D-44 in the
[implementation record](../audits/core-crm-cms-database-implementation-record.md)
hold it back until the owner approves the cost. The containers above prove none
of the steps below.

Restore into a **new project**, and keep the old one readable. A restore in
place overwrites the only record of what happened after the restore point. Ask
the owner before starting: a new project has a monthly cost.

### 1. Stop everything that writes or sends

Do this before the restore, and undo it only in step 6. A restored database
holds work that was already done after the restore point. A job that runs on it
can charge, refund or send a second time.

- Pause every Inngest function of the admin app. The list is `functions` in
  `packages/api/src/workflows/serve.ts`. Record the time. Inngest finishes the
  step it is in, so wait for running functions to stop. Events that arrive
  during the pause are kept and skipped.
- Pause the three Vercel projects, so nobody writes to the old project and
  webhook handlers stop.
- Until step 6, only one admin app points at the new project: one that nobody
  else can reach, for the commands of step 4. No worker does.

### 2. Restore

In the old project's dashboard, open Database, Backups, **Restore to a new
project**, and choose the latest point before the damage. Write down that exact
time as the restore point. Do not delete the old project: its backups go with
it. Supabase does not let a project made this way be the source of another
copy.

### 3. Make the new project quiet and complete

- **Extensions that act on their own.** Core's migrations install neither
  `pg_cron` nor `pg_net`, but a copy keeps whatever the old project had. Read
  what is there:

  ```sql
  SELECT extname FROM pg_extension
  WHERE extname IN ('pg_cron', 'pg_net', 'wrappers');
  ```

  If `pg_cron` is listed, read `cron.job` and unschedule each job. Disable
  `pg_net` and `wrappers` before anything else runs.

- **Mail.** The custom SMTP sender is an Auth setting, so the copy has none.
  Leave it unset until step 6.
- **Settings that are not copied:** Auth settings and API keys, Realtime
  settings, Edge Functions, and Storage buckets with their objects. Set Auth and
  the buckets again from source.
- **Stored files.** A restore brings back the rows about files and not the
  files. Until the second copy exists, copy them from the old project. If the
  old project is lost, they are lost.
- **Passwords.** Daily backups do not keep the passwords of custom roles. Point
  the release environment at the new project
  ([Secrets and variables](./release-job.md#secrets-and-variables)), then
  dispatch `set-cms-role-passwords`, which covers `cms_owner` and `cms_runtime`
  ([The CMS role passwords](./release-job.md#the-cms-role-passwords)). Run it
  after a point-in-time restore too: it leaves a password that works alone. The
  rehearsal's list of custom roles shows whether a later migration added
  another.

### 4. Carry over what must not come undone

A restore gives back access, permission and work that somebody had already
ended. Compare the old project with the new one from the restore point on, and
apply each later decision to the new project with the command staff or operators
use for it, not by writing rows. At least:

| Later decision                                     | Where to look in the old project                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Organizations suspended or closed                  | `public.tenants`                                                                                                  |
| People whose access ended, and revoked invitations | `authz.memberships`, `authz.platform_operators`, `public.membership_invitations`                                  |
| Monthly gifts stopped                              | `public.recurring_groups`                                                                                         |
| Unsubscribes, bounces and complaints               | `public.email_suppressions`                                                                                       |
| Pages and stories withdrawn, people made private   | `public.site_release_heads`, `public.parties`                                                                     |
| Files purged                                       | `public.media_storage_generations`                                                                                |
| Payments, refunds and mail already sent            | `public.recurring_provider_ops`, `public.workflow_dispatch_requests`, and the event lists in Stripe and in Resend |

Accepted contracts set this order: later restrictions first, then readers and
jobs
([ADR-0038](../adr/0038-purpose-owned-records-schedules-and-verified-disposal.md),
`openspec/contracts/document-production.md`,
`openspec/contracts/missionary-workspace-depth.md` REQ28-Q22,
`openspec/contracts/governed-sms.md`,
`openspec/contracts/enterprise-identity.md`). Core has no tool for this step.
#2683 owns the one outside journal that will supply it.

If the old project cannot be read, only the outside records are left: Stripe,
Resend, and the logs of Vercel and Inngest. Treat every item in the table that
they cannot settle as unknown. Keep its organization, page or sender closed
until somebody responsible has decided.

### 5. Check before opening

- Fetch the bytes of an issued receipt and of a public image.
- End every session, so a session that was revoked after the restore point does
  not come back.
- Have a second person read the list from step 4 and confirm each line.

### 6. Open

1. Give the three Vercel projects the new project's settings
   ([environments](./environments.md)), unpause them, and dispatch `release`
   with `apps: all`. The job runs the catalog gates, the schema fingerprint and
   the migration heads on the new project before it deploys
   ([release job](./release-job.md)). If one fails, stop there.
2. Set the Auth SMTP sender.
3. Resume the Inngest functions one at a time, with those that move money and
   send mail last. Before each, read the work it would pick up. Replay skipped
   events only for work that did not happen.
4. Keep the old project, readable and without writers, until the owner says it
   can go.

Official references:

- [Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)
- [Database backups](https://supabase.com/docs/guides/platform/backups)
- [Pausing Inngest functions](https://www.inngest.com/docs/guides/pause-functions)

## Deployment Cost And Reliability Control

Vercel affected-project deployments are the first monorepo spend-control gate
for the three Core app projects. Verify the live project setting with:

```bash
bun run verify:vercel-affected-projects
```

Use the full build-control verifier when changing Vercel build controls:

```bash
bun run verify:vercel-build-controls
```

The app-level `vercel.json` files still own the ignored-build command for each
Vercel project as the source-controlled fallback:

- `apps/admin/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs admin`
- `apps/donor/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs donor`
- `apps/missionary/vercel.json`: `node ../../scripts/vercel/should-ignore-build.mjs missionary`

The affected-project gate should skip unchanged projects before they occupy a
Vercel build slot. The helper skips docs, tests, phase evidence, OpenSpec-only
text, and other non-runtime changes while failing closed for unknown apps,
missing diffs, empty diffs, or Git errors. Shared runtime inputs still build all
affected apps.

The same `vercel.json` files also pin Vercel builds to root Turbo scripts:

- `apps/admin/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:admin`
- `apps/donor/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:donor`
- `apps/missionary/vercel.json`: `cd ../.. && bunx bun@1.5.0 run build:missionary`

Those commands keep each project app-scoped while letting Turbo reuse the
monorepo task graph and Vercel Remote Cache.

The app-level branch gate allows only `production` and `develop` Git deployments,
explicitly disables the absent legacy `main` name, and closes all other branches with
`"*": false`. Vercel project settings should also keep Preview Deployments
disabled and set build queue behavior to `WAIT_FOR_NAMESPACE_QUEUE`.

## Checklist

- [ ] Environment names were inventoried without printing values.
- [ ] Sentry release/source map behavior was proven with and without
      `SENTRY_AUTH_TOKEN`.
- [ ] `/api/health` returned release metadata for all three apps or the
      production readiness report documented legacy `unknown` releases.
- [ ] Backup/restore proof ran against isolated disposable targets only, and is
      not reported as the hosted rehearsal.
- [ ] Vercel affected-project status, Remote Cache status, root Turbo build
      commands, build queue behavior, branch gates, and ignored-build behavior
      were tested if deployment controls changed.
- [ ] `docs/ci.md`, `docs/ops/deploy-checklist.md`,
      `docs/ops/environments.md`, and `docs/env-var-audit.md` match the
      implemented gate.
- [ ] Phase evidence records command results, target commit, provider status,
      and any explicit stop conditions.
