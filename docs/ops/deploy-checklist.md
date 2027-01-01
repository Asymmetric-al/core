# Deploy Checklist

Use this checklist for production deploys to the current Vercel Production
Branch. As of 2026-05-16, all three live Vercel projects (`admin`, `donor`, and
`missionary`) use `production` as the Production Branch. The normal production path is
`bun run release:production`; see [Production Release Guide](./production-release.md).
Follow [An ordinary release, in order](./release-job.md#an-ordinary-release-in-order).
Stop at a failed check or missing proof. After the push, follow
[recovery instructions](#5-if-something-is-wrong). Never cancel a migration.
The canonical repository has no `main` branch. Do not create or target one.

## 1. Pre-deploy

- [ ] CI checks pass (`lint`, `typecheck`, `unit tests`)
- [ ] Deployment discipline verifier passes:
      `bun run verify:deployment-discipline`
- [ ] Monorepo build-control verifier passes:
      `bun run verify:vercel-build-controls`
- [ ] GitHub branch protection matches the dated live inventory and any known
      drift is resolved: `docs/ci.md#branch-protection`
- [ ] Migrations reviewed for compatibility with the running apps, including the
      [checks before upgrading from release 14](./release-job.md#before-upgrading-from-release-14)
- [ ] [Database rehearsal](./release-job.md#pull-requests-that-carry-a-migration) passed on disposable preview at the chosen commit
- [ ] Vercel project Production Branch matches the intended release branch for all 3 projects
- [ ] All three apps disable Git deployments for `production` and `develop`
      in `vercel.json`. Only Release deploys production. Development refreshes
      at explicit checkpoints.
- [ ] The app-level `vercel.json` files keep the repo-owned ignored-build
      commands:
  - `apps/admin`: `node ../../scripts/vercel/should-ignore-build.mjs admin`
  - `apps/donor`: `node ../../scripts/vercel/should-ignore-build.mjs donor`
  - `apps/missionary`: `node ../../scripts/vercel/should-ignore-build.mjs missionary`
- [ ] Vercel affected-project deployments are enabled for `admin`, `donor`,
      and `missionary`: `bun run verify:vercel-affected-projects`
- [ ] The app-level `vercel.json` files keep root Turbo build commands:
  - `apps/admin`: `cd ../.. && bunx bun@1.5.0 run build:admin`
  - `apps/donor`: `cd ../.. && bunx bun@1.5.0 run build:donor`
  - `apps/missionary`: `cd ../.. && bunx bun@1.5.0 run build:missionary`
- [ ] Vercel build queue behavior is `WAIT_FOR_NAMESPACE_QUEUE` for `admin`,
      `donor`, and `missionary`
- [ ] Check the expected app selection against changes since each domain's live commit
- [ ] New env vars added to all 3 Vercel projects in Production scope
- [ ] Env var names inventoried without values:
      `bun run verify:vercel-env-inventory`
- [ ] Production settings pass before the push. In the checkout at the chosen
      commit, name the commit that is live now, because the chosen one has no
      build yet:
      `git fetch origin production && bun run verify:vercel-production -- --commit "$(git rev-parse origin/production)"`.
      For all three projects, require no missing or invalid value, no Postgres
      connection string, Git deployments disabled and the same
      `CORE_SERVE_UNDER_PATHS`. An app that serves an older recorded commit can
      still be `BLOCKED`, only because no deployment and no health commit
      matches.
- [ ] Sentry runtime DSNs are distinct from build-time source map upload:
      `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` enable reporting;
      `SENTRY_AUTH_TOKEN` is required only when release creation and source map
      upload should run during build
- [ ] Sentry release/source map behavior proved without printing token values:
      `bun run verify:sentry-release`
- [ ] Note the newest restorable backup of the database production uses and
      how far back recovery reaches. Keep gaps private. If none is usable or
      the backup is older than the owner accepts, stop for the owner's decision. See
      [Restoring a hosted database](./scale-observability-reliability.md#restoring-a-hosted-database).
- [ ] Backup/restore proof ran against isolated targets:
      `bun run verify:backup-restore`
- [ ] If syncing from GitHub Secrets, run `Sync Vercel Production Env` with
      `dry_run=true`, then with `dry_run=false` after the dry-run passes
- [ ] Resend production webhook exists at
      `https://admin.asymmetric.al<prefix>/api/email/webhooks/resend`
      (`<prefix>` is `/admin` when the admin build has
      `CORE_SERVE_UNDER_PATHS=1`, and empty with the switch off; see
      [Serving under paths](./release-job.md#serving-under-paths)); if missing,
      run `Configure Resend Production Webhook` with `dry_run=true`, then
      `dry_run=false`, giving that address as `endpoint` when the prefix is
      not empty
- [ ] Stripe event destinations exist on admin at
      `<prefix>/api/webhooks/stripe-connect` and
      `<prefix>/api/webhooks/stripe-payment-events`; the legacy per-app
      `/api/webhooks/stripe` endpoints were retired in AL-2681 part C-2b
- [ ] Release-specific rollback/forward-fix plan recorded and reviewed for this deploy; follow the [production release controls](./production-release.md).

The `legacy_saga` outbox check was a one-time step completed in release 9
(AL-2681, issue #2857 item 73). Do not repeat it.

## 2. Deploy

- [ ] Run the release command from a clean `develop` checkout at the chosen SHA. It pushes automatically after its checks.
      `bun run release:production`
- [ ] Monitor the Release plan, staged builds and promotions for all 3 projects:
  - `donor`
  - `missionary`
  - `admin`
- [ ] Do not force-deploy if any required build fails

## 3. Post-deploy smoke tests (within 5 minutes)

- [ ] App loads. With `CORE_SERVE_UNDER_PATHS` on, read the two dashboards
      through the donor front: their own domains answer an unstamped page or
      `/api/health` with an empty `403`, and only `/api/health/migrations` and
      the webhooks pass there (`packages/auth/front.ts`; see
      [Serving under paths](./release-job.md#serving-under-paths)):
  - `https://donor.asymmetric.al/`
  - switch off: `https://missionary.asymmetric.al/` and
    `https://admin.asymmetric.al/`
  - switch on: `https://donor.asymmetric.al/missionary/` and
    `https://donor.asymmetric.al/admin/`
- [ ] Health checks return `status:"ok"`, `checks.supabase:"ok"`, and
      `observability.release` metadata for the deployed surface:
  - `curl -sS https://donor.asymmetric.al/api/health`
  - switch off: `curl -sS https://missionary.asymmetric.al/api/health` and
    `curl -sS https://admin.asymmetric.al/api/health`
  - switch on: `curl -sS https://donor.asymmetric.al/missionary/api/health`
    and `curl -sS https://donor.asymmetric.al/admin/api/health`
- [ ] Auth works: log in with a test account, log out, then log back in
- [ ] Verify recent Stripe webhook deliveries. Get the owner's permission before sending a synthetic event.
- [ ] Check Supabase connectivity with a read on each surface. Production test writes require the owner's permission (see [step 7](./release-job.md#switching-it-on)).

## 4. Post-deploy monitoring (within 30 minutes)

- [ ] Sentry: check for new errors tagged with the deployed release
- [ ] Vercel Analytics: check for Web Vitals anomalies
- [ ] Supabase Dashboard: check for pool exhaustion and failed auth spikes
- [ ] Run the production readiness verifier against the deployed commit:
      `bun run verify:vercel-production -- --commit <sha>`
- [ ] Require `READY` at `<sha>` for each app built. The verifier expects that
      SHA on all three projects, so a skipped app can leave it `BLOCKED`.
      Keep the actual result. For each skip, confirm the plan and compare the
      domain's deployment ID, live commit and health with the pre-release
      record. Stop on unexplained differences or any other failure.

## 5. If something is wrong

- [ ] For a [partial promotion](./release-job.md#if-a-promotion-fails-part-way), fix forward and dispatch anew. Reserve Instant Rollback for a compatible recorded build after completed promotion.
- [ ] Review committed migrations separately. An app rollback leaves the database in place.
- [ ] Restore rehearsal or recovery work must target an isolated database first;
      never restore over production as a proof step
- [ ] Notify the team immediately with impact and mitigation status
