# Environments Operating Guide

## 1. Introduction

This document is the canonical reference for how environments are defined and operated across the Asymmetric.al platform. Production is where real donor data and live Stripe transactions will live, so strict environment discipline is required for every release and operational action. Today neither hosted Supabase project holds real donor data: the [database census](../audits/core-crm-cms-database-census.md) of 17 November 2026 found demo data, test personas and a few team members' logins in both, and the owner has classed all of it as fixtures (decision D-15 in the [implementation record](../audits/core-crm-cms-database-implementation-record.md)). For companion procedures that are out of scope here, see [production release controls](./production-release.md) and the [deploy checklist](./deploy-checklist.md). Each deployment needs its own reviewed rollback/forward-fix plan; this repository does not supply a universal database rollback procedure.

> **Domain ownership (2 December 2026).** Core domains serve sign-in, callbacks, host-only sessions, dashboards and signed-in checkout. An active organization domain serves its public website and can hand visitors to Core. Guest giving has a separate opening decision. See the [domain decision](../../openspec/changes/adopt-tenant-owned-domains/design.md).

## 2. Four-Environment Matrix

| Property      | Local                                | Preview                                                             | Development                                                                                                  | Production                                           |
| ------------- | ------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Trigger       | `bun run dev:*`                      | Disabled by default                                                 | Explicit checkpoint; merges to `develop` do not deploy                                                       | `bun run release:production` to `production`         |
| URL           | `localhost:3000`                     | `*.vercel.app`                                                      | `development-admin.asymmetric.al`, `development-donor.asymmetric.al`, `development-missionary.asymmetric.al` | `*.asymmetric.al`                                    |
| Supabase      | `bun run supabase -- start` (Docker) | Development for ordinary previews. Separate database for rehearsals | Development project; shared with ordinary previews and, until WP11, Production                               | Rebuilt development project until WP11; no live data |
| Stripe        | Test-mode                            | Test-mode                                                           | Test-mode                                                                                                    | Test mode until live cutover                         |
| Sentry        | Optional (DSN may be unset)          | Optional                                                            | Configured                                                                                                   | Configured                                           |
| Safe to break | Yes - fully disposable               | No reset of shared development. Rehearsals reset only preview       | No reset. Production domains read this database until WP11                                                   | No: public production domains serve this build       |
| Seed data     | Local seed script                    | Shared test data                                                    | Demo data on shared development                                                                              | Shared development demo data until WP11              |

Since the first [production release](./release-job.md#switching-it-on) on 22 November 2026, Production and ordinary QA previews use the rebuilt development project. Keep live data out until WP11. There are no automatic Git previews. An eligible pull request without migrations can get an ordinary preview through the label-gated QA workflow. A migration pull request can rehearse the database separately (section 4).

## 3. Local Development Setup

For full setup details and troubleshooting, use [README.md](../../README.md). The essential local workflow is:

1. Run `bun run setup` (first run creates `.env.local` with placeholders).
2. Fill in required values:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
3. Start local Supabase with `bun run supabase -- start` (Docker; config in [supabase/config.toml](../../supabase/config.toml)).
4. Run one app or all apps:
   - `bun run dev:admin`
   - `bun run dev:donor`
   - `bun run dev:missionary`
   - or `bun run dev` to run all three via Turbo

All other `.env.example` entries (Stripe, Sentry, Cloudinary, Email, PDF, etc.) are optional for local development.

## 4. Preview Environment Setup

Git deployments are off. The QA smoke workflow handles eligible pull requests labelled `qa:smoke`.

- Without a migration, the workflow can deploy ordinary Vercel previews of all three apps. Use the development project, `https://pnmlrbgjiqzzsthsoikm.supabase.co`, and its matching keys.
- With a migration, the [database rehearsal](./release-job.md#pull-requests-that-carry-a-migration) runs under the GitHub environment `release-preview`. It resets and rebuilds only the disposable preview database. Vercel deployments and browser smoke for this path await the separate `preview-database` custom environment (D-38). Keep `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY` unset in the repository and `release-preview`.
- Before a release, rehearse the exact branch head with `commit_sha`. This path always skips Vercel and Playwright.
- Keep both projects to test data only.

### 4.1 Preview env vars (scope: Preview only)

Set the following values in Vercel **Preview** scope for all three projects:

| Variable                             | Value / Source                        | Notes                                      |
| ------------------------------------ | ------------------------------------- | ------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`           | Development Supabase URL              | `https://pnmlrbgjiqzzsthsoikm.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`      | Development Supabase anon key         | Supabase dashboard                         |
| `SUPABASE_SERVICE_ROLE_KEY`          | Development Supabase service role key | Supabase dashboard (server only)           |
| `STRIPE_SECRET_KEY`                  | `sk_test_...`                         | Stripe test-mode secret key                |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_...`                         | Stripe test-mode publishable key           |
| `NEXT_PUBLIC_APP_URL`                | `https://$VERCEL_URL`                 | Uses Vercel system variable                |
| `NEXT_PUBLIC_SENTRY_DSN`             | Preview Sentry DSN                    | Optional in preview                        |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`  | Preview/shared Cloudinary cloud name  | Non-secret identifier                      |

`STRIPE_WEBHOOK_SECRET` left `@asym/env` in AL-2681 WP8b. It signed the legacy `/api/webhooks/stripe` route, which AL-2681 part C-2b retired, and no environment needs it; it is removed from the three Vercel projects once that release is live. `STRIPE_CONNECT_WEBHOOK_SECRET` is likewise unset in local and preview environments; while unset, `apps/admin` `/api/webhooks/stripe-connect` answers `503` without touching the database. The connected-accounts endpoint is a Stripe event destination on the platform's own account ("Events from: Your account"), payload style **thin**, subscribed to the Accounts v2 account events `v2.core.account.created`, `v2.core.account.updated`, `v2.core.account.closed`, `v2.core.account[requirements].updated` and `v2.core.account[configuration.merchant].capability_status_updated`; `STRIPE_CONNECT_WEBHOOK_SECRET` is that destination's own signing secret. A thin event names the account but carries no state, so the endpoint reads the account from Stripe with `STRIPE_SECRET_KEY` before it changes a binding. In this program that key must be a test key (`sk_test_` or `rk_test_`): onboarding and the endpoint refuse a live key.

### 4.2 Layered monorepo build controls

The three Core Vercel projects use four build-control layers to contain Build
CPU and on-demand deployment waste without changing runtime behavior or the
production release branch.

1. **Vercel affected-project deployments:** preferred first layer because
   Vercel can skip unchanged monorepo projects before they occupy build slots.
2. **Repo `ignoreCommand`:** source-controlled fallback for docs-only,
   evidence-only, tests-only, OpenSpec-only, and other non-runtime changes.
3. **Root Turbo build commands:** app-scoped Vercel builds execute from the
   monorepo root so Turbo can reuse the workspace graph and remote cache.
4. **Verifier:** `bun run verify:vercel-build-controls` checks live Vercel
   settings, Vercel Remote Cache status, app `vercel.json` controls, `.turbo`
   ignore posture, and the local ignored-build decision matrix.

Vercel affected-project deployments are enabled on the three Core app projects:

| Vercel project | Project ID                         | App root          |
| -------------- | ---------------------------------- | ----------------- |
| `admin`        | `prj_SB9DucsrJOT0wF1v43SWMFsSNdn8` | `apps/admin`      |
| `donor`        | `prj_dZG3XkklLVZyqm85FW5Vvv7ph3kL` | `apps/donor`      |
| `missionary`   | `prj_6tXSJKsdv2JpK70GKkg9HIg5hiYN` | `apps/missionary` |

Verify the Vercel-side gate without printing secrets:

```bash
bun run verify:vercel-affected-projects
```

Run the complete build-control verifier before and after deployment-control
changes:

```bash
bun run verify:vercel-build-controls
```

Enable or repair the setting for all three projects:

```bash
bun run ops:vercel-enable-affected-projects
```

The enable command captures a sanitized `/tmp/asym-vercel-affected-projects-*`
snapshot before mutating Vercel, patches only
`enableAffectedProjectsDeployments: true`, then re-reads the three projects.
This affected-project operation does not change branch gates, build queue
behavior, or deployment source; those controls are adjacent deployment
discipline settings and remain outside this phase.

Each Vercel app also owns its install, build, and ignored-build commands in
`apps/*/vercel.json`. Those files must **omit** `bunVersion`: that key selects
the [Bun Functions runtime](https://vercel.com/docs/functions/runtimes/bun)
(`"1.4.x"` or `"1.x"`), not the package manager. These projects stay on the
Next.js + Node 24.x Functions runtime.

| Vercel project | `installCommand`                                       | `buildCommand`                         | `ignoreCommand`                                                |
| -------------- | ------------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------- |
| `admin`        | `bunx bun@1.5.0 install --cwd ../.. --frozen-lockfile` | `cd ../.. && bun run build:admin`      | `node ../../scripts/vercel/should-ignore-build.mjs admin`      |
| `donor`        | `bunx bun@1.5.0 install --cwd ../.. --frozen-lockfile` | `cd ../.. && bun run build:donor`      | `node ../../scripts/vercel/should-ignore-build.mjs donor`      |
| `missionary`   | `bunx bun@1.5.0 install --cwd ../.. --frozen-lockfile` | `cd ../.. && bun run build:missionary` | `node ../../scripts/vercel/should-ignore-build.mjs missionary` |

Vercel runs `ignoreCommand` from the app root. The helper returns `0` to skip
the build and `1` to continue the build, matching Vercel's ignored-build
contract. It intentionally fails closed: an unknown app name, first commit,
missing diff, empty diff, or Git diff failure continues the build instead of
skipping it.

Current affected-project scope:

- `apps/admin/**`, `apps/donor/**`, or `apps/missionary/**` builds only the
  matching app.
- Shared runtime/build inputs can still build all three apps, including `packages/**`,
  `tooling/**`, `scripts/vercel/**`, `scripts/resolve-monorepo-root.mjs`,
  `package.json`, lockfiles, `turbo.json`, root TypeScript/build config files,
  and `.vercelignore`.
- Docs, phase evidence, tests, OpenSpec-only text, GitHub workflow-only changes,
  and other non-runtime files should be skipped by Vercel's affected-project
  gate before a build slot is occupied; the ignored-build command remains the
  fallback layer.
- Vercel build queue behavior should be `WAIT_FOR_NAMESPACE_QUEUE` on all three
  projects so bursts serialize at the namespace queue instead of fanning out
  avoidable concurrent builds.
- `.turbo` remains ignored in Git and Vercel upload inputs. Do not commit
  `.turbo/config.json`; Vercel Remote Cache plus `TURBO_TOKEN` / `TURBO_TEAM`
  remains the shared cache path for Vercel and CI.

Local decision checks can import the helper directly:

```bash
node -e "import('./scripts/vercel/should-ignore-build.mjs').then(({resolveBuildDecision}) => console.log(resolveBuildDecision({app: 'admin', changedFiles: ['docs/ops/environments.md']})))"
```

Each app also keeps source-controlled Git deployment branch gates in
`apps/*/vercel.json`:

- `production`: disabled; a release goes through `bun run release:production` and the release job
- `develop`: disabled; development hosts refresh only at explicit checkpoints
- `main`: deny-only legacy name; no canonical branch exists
- all other branches: no Git deployment creation because `"*": false` closes
  the default auto-deploy path

The local release guard blocks accidental direct pushes to `production`; use
`bun run release:production` for production.

Track deploy-related spend with `vercel usage` and the Vercel Usage dashboard. The Release workflow asks Vercel to build the exact Git source for each selected project, checks the staged deployment, then promotes the same id without rebuilding. Vercel’s automatic Git deployments stay off.

Official references:

- [Vercel monorepos](https://vercel.com/docs/monorepos)
- [Vercel project update API](https://vercel.com/docs/rest-api/reference/endpoints/projects/update-an-existing-project)
- [Vercel Turborepo](https://vercel.com/docs/monorepos/turborepo)
- [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration)
- [Vercel `vercel.json` `ignoreCommand`](https://vercel.com/docs/project-configuration/vercel-json)
- [Vercel CLI](https://vercel.com/docs/cli)
- [Turborepo remote caching](https://turborepo.dev/docs/core-concepts/remote-caching)
- [Turborepo CI setup](https://turborepo.dev/docs/guides/ci-vendors)

## 5. Development Environment Setup (`develop`)

Development uses Vercel’s `core-development` custom environment and branch `develop`. It is separate from Preview and Production in Vercel, but ordinary QA previews and Production use the same development Supabase project until WP11. A merge does not refresh the development deployments.

### 5.1 Canonical development URLs

| App        | Vercel project | Development URL                                |
| ---------- | -------------- | ---------------------------------------------- |
| Admin      | `admin`        | `https://development-admin.asymmetric.al`      |
| Donor      | `donor`        | `https://development-donor.asymmetric.al`      |
| Missionary | `missionary`   | `https://development-missionary.asymmetric.al` |

### 5.2 Development Supabase project

The canonical development database is the visible Supabase project in the normal
Asymmetrical Supabase organization. Its dashboard display name should be
`development`; if the Supabase dashboard still shows `develop`, rename only the
display name and keep the project ref unchanged.

| Environment | Supabase project | Project ref            | Project URL                                | Policy                                                                                                                                                                                                                                                                                                                  |
| ----------- | ---------------- | ---------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Development | `development`    | `pnmlrbgjiqzzsthsoikm` | `https://pnmlrbgjiqzzsthsoikm.supabase.co` | Demo/test data only                                                                                                                                                                                                                                                                                                     |
| Preview     | `preview`        | `btewedpsxwsjczvmegby` | `https://btewedpsxwsjczvmegby.supabase.co` | Rebuilt from source and seeded (`supabase/seed.sql`, its seeded logins given the release secret). Renamed from `production` on 18 November 2026. The production-named project, rebuilt from source as the disposable `preview` project and the project of WP1.6's hosted proofs; WP11 decides production's own database |
| Deleted     | Vercel-managed   | `uarazyactrqlxzmeygmr` | `https://uarazyactrqlxzmeygmr.supabase.co` | Exported, verified unused, deleted                                                                                                                                                                                                                                                                                      |

Do not point development at the Vercel-managed Supabase project ref
`uarazyactrqlxzmeygmr`. It was created by the Vercel/Supabase integration and
is intentionally retired in favor of the team-owned Supabase project above.

Cleanup state from the 2026-05-15 environment cutover:

- `pnmlrbgjiqzzsthsoikm` received all repo migrations and the development/demo seed.
- `uarazyactrqlxzmeygmr` was exported, verified absent from active
  production/development Vercel env pulls, and deleted.
- Completed exports are kept outside the repository on the maintainer's machine.
- Remaining Supabase dashboard cleanup: rename display name `develop` to
  `development`.

Configured development Auth redirect URLs in the `pnmlrbgjiqzzsthsoikm` Supabase
Auth config:

- `https://development-admin.asymmetric.al/**`
- `https://development-donor.asymmetric.al/**`
- `https://development-missionary.asymmetric.al/**`

Access policy: do not recover or share existing passwords. Inventory
admin-capable Auth users in Supabase and use Supabase invite/reset-password
flows for development access.

### 5.3 Vercel `core-development` custom environment (all 3 projects)

For each Vercel project (`admin`, `donor`, `missionary`):

1. Select the custom environment `core-development`, not Vercel’s built-in Development scope.
2. Assign branch `develop` to `core-development`.
3. Set the following variables in that custom environment:

| Variable                             |
| ------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`           |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`      |
| `SUPABASE_SERVICE_ROLE_KEY`          |
| `STRIPE_SECRET_KEY`                  |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` |
| `NEXT_PUBLIC_APP_URL`                |
| `NEXT_PUBLIC_SITE_URL`               |
| `INNGEST_EVENT_KEY`                  |
| `INNGEST_SIGNING_KEY`                |
| `SENTRY_DSN`                         |
| `NEXT_PUBLIC_SENTRY_DSN`             |
| `SENTRY_AUTH_TOKEN`                  |
| `SENTRY_ORG`                         |
| `SENTRY_PROJECT`                     |
| `SENTRY_RELEASE`                     |
| `RESEND_API_KEY`                     |
| `RESEND_WEBHOOK_SECRET`              |
| `RESEND_ENCRYPTION_KEY`              |
| `NEXT_PUBLIC_CLOUDINARY_ENABLED`     |
| `NEXT_PUBLIC_CLOUDINARY_API_KEY`     |
| `CLOUDINARY_API_SECRET`              |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`  |

On the `admin` project only, also set `STRIPE_CONNECT_WEBHOOK_SECRET` once the Connect event destination exists (section 5.5). `donor` and `missionary` do not host that endpoint and must not hold its signing secret.

On the `admin` project only, set `STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET` once the connected accounts' payment-event destination exists (AL-2681, WP8a part 2 rest). It is a second event destination, of snapshot events from connected accounts, at `/api/webhooks/stripe-payment-events`; the endpoint answers `503` while the variable is unset. On the `donor` project, `TURNSTILE_SECRET_KEY` holds the secret of this environment's Cloudflare Turnstile key pair and `GUEST_GIVING_ENABLED` stays `false` until guest giving opens; while it is `false` the checkout's config read answers "giving unavailable".

Set `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_SITE_URL` to the HTTPS development origin of the project (section 5.1). On admin set `DONOR_APP_URL` and `NEXT_PUBLIC_DONOR_URL` to `https://development-donor.asymmetric.al`. Use the Inngest Development event and signing keys on all three projects in `core-development`; do not copy the Production pair here.

Supabase-specific development values must resolve to project ref
`pnmlrbgjiqzzsthsoikm`:

| Variable                        | Admin | Donor | Missionary | Notes                                                                                                          |
| ------------------------------- | ----- | ----- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Yes   | Yes   | Yes        | `https://pnmlrbgjiqzzsthsoikm.supabase.co`                                                                     |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes   | Yes   | Yes        | Client-safe key from the development Supabase project                                                          |
| `SUPABASE_SERVICE_ROLE_KEY`     | Yes   | Yes   | Yes        | Server-only key from the development Supabase project                                                          |
| `SUPABASE_SECRET_KEY`           | Yes   | Yes   | Yes        | Server-only `sb_secret_` key, read by `packages/api/src/auth/auth-links.ts` alone; required in both path modes |
| `SUPABASE_DB_URL`               | No    | No    | No         | Release-only; remove project entries and unlink team-shared entries from every app environment they reach.     |
| `PAYLOAD_DATABASE_URI`          | Yes   | No    | No         | Restricted `cms_runtime` role on the development session pooler; verify-full.                                  |
| `PAYLOAD_DATABASE_SSL_CA`       | Yes   | No    | No         | Development project CA used to verify the pooler.                                                              |

On admin also set `PAYLOAD_SECRET`. Payload and the Web Studio tenant cookie take their signing key from it; if it is unset, the admin app throws outside local development and tests (`apps/admin/src/cms/payload-secret.ts`). Donor and missionary do not use it.

Merges to `develop` do not deploy. To refresh the three domains, follow the [development checkpoint](./release-job.md#switching-it-on): force builds of the exact commit in `core-development`, confirm the deployment ids and aliases, check detailed health and run the hosted smoke. Before a release record the signed-in evidence against the commit actually exercised.

Verify the development Supabase/Vercel map without printing secrets:

```bash
bun run verify:vercel-env-inventory -- --environments production,core-development
```

Expected refs:

- Production reads `pnmlrbgjiqzzsthsoikm`, marked `shared` since 28 December 2026 (run 50877000460), until WP11. The active database rehearsal uses `btewedpsxwsjczvmegby`, marked `disposable`. Neither project is for live data.
- Development is `pnmlrbgjiqzzsthsoikm`.
- No active Vercel environment variable should reference `uarazyactrqlxzmeygmr`.

### 5.4 DNS + domains

Assign these domains to each project's `core-development` environment and point DNS CNAME records to Vercel:

- `development-admin.asymmetric.al` -> `admin`
- `development-donor.asymmetric.al` -> `donor`
- `development-missionary.asymmetric.al` -> `missionary`

### 5.5 Stripe webhooks (test mode)

Use these Stripe test-mode event destinations, both on the admin app.
`<prefix>` is `/admin` when the admin build has `CORE_SERVE_UNDER_PATHS=1`, and
empty with the switch off (the default; see
[Serving under paths](./release-job.md#serving-under-paths)):

| App   | Endpoint URL                                                                                                                                                                                                                           |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin | `https://development-admin.asymmetric.al<prefix>/api/webhooks/stripe-connect` (event destination: events from your account, thin payload, Accounts v2 account events; uses `STRIPE_CONNECT_WEBHOOK_SECRET`, optional until configured) |
| Admin | `https://development-admin.asymmetric.al<prefix>/api/webhooks/stripe-payment-events` (connected accounts' payment events, snapshot payload; uses `STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET`, optional until configured)                    |

The legacy `/api/webhooks/stripe` endpoint on admin, donor and missionary was retired in AL-2681 part C-2b; delete it in Stripe.

Create the `/api/webhooks/stripe-payment-events` destination in test mode with
"Events from: Connected accounts", payload style **snapshot** and API version
`2026-05-27.dahlia`, the version the server pins in
`packages/api/src/stripe/api-version.ts`. Subscribe it to these event types:

- one-time gifts: `payment_intent.succeeded`, `payment_intent.payment_failed`,
  `payment_intent.processing` and `payment_intent.canceled`
- monthly gifts: `invoice.created`, `invoice.finalized`, `invoice.paid`,
  `invoice.payment_failed`, `invoice.voided`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `payment_method.updated` and
  `payment_method.automatically_updated`
- refunds: `charge.refunded`, `charge.refund.updated`, `refund.created`,
  `refund.updated` and `refund.failed`
- disputes: `charge.dispute.created`, `charge.dispute.updated`,
  `charge.dispute.closed`, `charge.dispute.funds_withdrawn` and
  `charge.dispute.funds_reinstated`

`charge.refunded` carries the total paid back for a charge, not the refunds that
make it up. Those arrive in the other refund types. Giving checks one against
the other, so it needs both.

Stripe sends only the types a destination subscribes to, so a type left out
causes no error in the app: its events never arrive. A monthly gift posts from
`invoice.paid`, not from the payment intent of its invoice. The endpoint
answers `200` and takes no action for an event from the platform's own
account, from a connected account it does not know, or in live mode, and for a
type it has no handler for.

If the development domain is protected by Vercel Authentication, Stripe cannot
reach the endpoint directly. A protected endpoint returns Vercel `401`
before the Next.js route runs, which Stripe records as a failed delivery.

Preferred protected-development setup:

1. In the Vercel project for the app, generate a Protection Bypass for
   Automation secret for development webhook automation.
2. In Stripe test mode, configure the endpoint URL with the bypass query
   parameter:

   ```text
   https://development-admin.asymmetric.al<prefix>/api/webhooks/stripe-payment-events?x-vercel-protection-bypass=<VERCEL_AUTOMATION_BYPASS_SECRET>
   ```

3. Do not add `x-vercel-set-bypass-cookie` to Stripe webhook URLs; Stripe
   needs a one-request server-to-server bypass, not a browser cookie.
4. Copy each destination's signing secret into the admin app's
   `STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET` or `STRIPE_CONNECT_WEBHOOK_SECRET`
   in Vercel `core-development` scope, then redeploy if either the webhook
   signing secret or the Vercel bypass secret changed. Give the
   `/api/webhooks/stripe-connect` destination's URL the same
   `x-vercel-protection-bypass` query parameter, and run step 5's check
   against its path as well.
5. Verify without exposing secrets:

   ```bash
   curl -i -X POST "https://development-admin.asymmetric.al<prefix>/api/webhooks/stripe-payment-events" \
     -H "content-type: application/json" \
     --data "{}"
   ```

   Without a bypass parameter, protected development should return Vercel `401`.
   With the bypass parameter and no Stripe signature, the request should reach
   the app and return JSON `400` with `Missing Stripe signature.` (`503` while
   the destination's signing secret is unset). A real Stripe
   test event should then return `2xx` and appear as delivered in Stripe
   Workbench.

Alternative: add the development custom domain as a Vercel Deployment Protection
Exception. This makes the entire development domain public, so only use it when
that exposure is acceptable.

### 5.6 Development sync policy and Inngest note

- Development deploy trigger: an explicit checkpoint; merges to `develop` do
  not deploy automatically.
- Production deploy trigger: `bun run release:production` pushes a verified
  commit to `production`, the Vercel Production Branch.
- The canonical repository has no `main` branch; do not create, sync, merge, or
  deploy one. Deny-only deployment configuration may still mention it.
- Refresh development on the chosen commit; a merge alone leaves the existing aliases in place.
- All three `core-development` deployments require the Inngest Development pair. Setting the keys does not sync the development app to Inngest; that sync was not observed at the first release. Before shortening any schedule, compare the [twelve schedules](./release-job.md#switching-it-on) (439 runs a day) plus steps, retries and events with the active plan's limit (D-141).

## 5.7 Production Vercel requirements

The [Release workflow](./release-job.md#switching-it-on) is on. A checked push to `production` starts the job, not a Vercel Git deployment. After its database gates the workflow stages, health-checks and promotes the selected apps. No app may receive a privileged Postgres URL, including through a team-shared variable; admin alone uses a restricted CMS login. Until WP11 all three production domains read rebuilt development. Do not load live donor or payment data.

If the team later migrates Production away from `production`, change the Vercel
project Production Branch for `admin`, `donor`, and `missionary`, ensure the
new branch contains the current `production` lineage, update this guide, and only then
adjust app-level deployment branch gates.

Set these Vercel variables in the **Production** scope before deploying:

| Variable                               | Admin                               | Donor                       | Missionary                | Notes                                                                                                                                                                                                                                                                                             |
| -------------------------------------- | ----------------------------------- | --------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             | Yes                                 | Yes                         | Yes                       | Development project until WP11                                                                                                                                                                                                                                                                    |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`        | Yes                                 | Yes                         | Yes                       | Client-safe key from that same project                                                                                                                                                                                                                                                            |
| `SUPABASE_SERVICE_ROLE_KEY`            | Yes                                 | Yes                         | Yes                       | Server-only key from that same project                                                                                                                                                                                                                                                            |
| `STRIPE_SECRET_KEY`                    | Yes                                 | Yes                         | Yes                       | Use test mode pending live cutover; not observable from the public bundle                                                                                                                                                                                                                         |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`   | Yes                                 | Yes                         | Yes                       | Use test mode; verify the delivered bundle before accepting the release                                                                                                                                                                                                                           |
| `STRIPE_CONNECT_WEBHOOK_SECRET`        | Optional until configured           | No                          | No                        | Signing secret (`whsec_...`) of the thin event destination for Accounts v2 account events at `/api/webhooks/stripe-connect`; returns `503` while unset                                                                                                                                            |
| `STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET` | Optional until configured           | No                          | No                        | Signing secret (`whsec_...`) of the snapshot event destination for connected accounts' payment events at `/api/webhooks/stripe-payment-events`; returns `503` while unset                                                                                                                         |
| `TURNSTILE_SECRET_KEY`                 | No                                  | Optional until giving opens | No                        | Secret of this environment's Cloudflare Turnstile key pair; server-only                                                                                                                                                                                                                           |
| `GUEST_GIVING_ENABLED`                 | No                                  | `false` until giving opens  | No                        | `true` opens the anonymous checkout config read; while `false` it answers "giving unavailable"                                                                                                                                                                                                    |
| `ACCOUNT_CLOSURE_ENABLED`              | No                                  | `false`                     | No                        | Controls account closure on all three servers. Leave off until [identity operations](./identity-lifecycle.md) are qualified, including mail, provider stops, alert delivery and recovery.                                                                                                         |
| `PUBLIC_RELEASES_ENABLED`              | No                                  | `false` until releases open | No                        | `true` admits by one `admit_public_request` read and renders live pages; other values keep the name lookup, 404 page paths and fail validation unless empty or `false`                                                                                                                            |
| `RECEIPT_FILE_RENDERING_ENABLED`       | `false` until the owner turns it on | No                          | No                        | `true` lets the half-hourly receipt-file job render through the PDF provider when that provider is configured in production mode; unset or `false` renders nothing and calls no provider                                                                                                          |
| `CRM_DUPLICATE_SCAN_ENABLED`           | `false` until the owner turns it on | No                          | No                        | Enable only after the duplicate comparison migration (`20270357366777`) and policy are live. While off, the job makes no database call and staff search returns 503.                                                                                                                              |
| `SETTLEMENT_EVIDENCE_ENABLED`          | `false` until the owner turns it on | No                          | No                        | `true` lets the hourly settlement job read payouts and balance movements of test-mode accounts; unset or `false` calls neither provider nor database                                                                                                                                              |
| `AGENT_CONNECTIONS_ENABLED`            | `false` until the owner turns it on | Same value as admin         | No                        | `true` lets programs connect as an organization's agent (admin) and read at `/api/mcp` on its address (donor), while `CORE_SERVE_UNDER_PATHS` is off. A person can always disconnect                                                                                                              |
| `AGENT_CONNECTIONS_ISSUER`             | No                                  | When connections are on     | No                        | Server-only. Match admin’s `NEXT_PUBLIC_APP_URL` with no path or trailing slash. In Production use `https://admin.asymmetric.al`. Missing or wrong: reads stay off, builds still run                                                                                                              |
| `REPLY_CHECK_SENDING_ENABLED`          | `false` until the owner turns it on | No                          | No                        | `true` mails a code to a mailbox outside Asym that a staff administrator wants to prove, and the test message for a public address to a proved mailbox, through the organization's own connection; unset or `false` sends nothing. A code that was mailed before can still be entered             |
| `RESEND_RECEIVING_ENABLED`             | `false` until the owner turns it on | No                          | No                        | `true` lets an administrator set up receiving through the organization's own Resend connection, lets its signed address take mail and lets the half-hourly job look for missed mail; unset or `false` does none of it. Not before the release has tested how Resend marks arriving mail (AL-1806) |
| `SUPPORT_ADDRESS_SETUP_ENABLED`        | `false` until the owner turns it on | No                          | No                        | `true` lets a tenant administrator set up an email address for a Support inbox. Unset or `false` starts, changes and activates nothing; an administrator can still see and end what was begun, held mail stays held, and an address that is already active keeps working                          |
| `SUPPORT_REPLY_SENDING_ENABLED`        | `false` until the owner turns it on | No                          | No                        | `true` lets Support Hub email replies through the organization's own connection; otherwise they are only recorded. Turn it on once nobody would go back to the release before AL-1743                                                                                                             |
| `SUPPORT_REQUESTS_ENABLED`             | `false` until the owner turns it on | No                          | No                        | `true` lets Support agents record requests made by phone or in person, and administrators add an inbox without an address. Sends nothing. Turn it on once no release before AL-1835 runs                                                                                                          |
| `UNSCANNED_FILE_UPLOADS_ENABLED`       | Unset; only the owner may set it    | No                          | No                        | `true` lets private files be added without a malware scan; unset or `false` refuses them ([Private files](../security/private-files.md))                                                                                                                                                          |
| `SENTRY_DSN`                           | Yes                                 | Yes                         | Yes                       | Required by protected deployment env validation                                                                                                                                                                                                                                                   |
| `NEXT_PUBLIC_SENTRY_DSN`               | Yes                                 | Yes                         | Yes                       | Public client DSN when browser reporting is enabled                                                                                                                                                                                                                                               |
| `SENTRY_AUTH_TOKEN`                    | If uploading source maps            | If uploading source maps    | If uploading source maps  | Build-only token; enables Sentry release creation and source map upload                                                                                                                                                                                                                           |
| `SENTRY_ORG`                           | Optional                            | Optional                    | Optional                  | Build-time Sentry org override; defaults to `asymmetrical-4w`                                                                                                                                                                                                                                     |
| `SENTRY_PROJECT`                       | Optional                            | Optional                    | Optional                  | Build-time Sentry project override; defaults to `javascript-nextjs`                                                                                                                                                                                                                               |
| `SENTRY_RELEASE`                       | Optional                            | Optional                    | Optional                  | Manual release name override; otherwise the Vercel commit SHA is used                                                                                                                                                                                                                             |
| `RESEND_API_KEY`                       | Yes                                 | Yes                         | Yes                       | Production Resend API key; use `re_...`                                                                                                                                                                                                                                                           |
| `RESEND_WEBHOOK_SECRET`                | Yes                                 | Yes                         | Yes                       | Production Resend webhook signing secret                                                                                                                                                                                                                                                          |
| `RESEND_ENCRYPTION_KEY`                | Yes                                 | Yes                         | Yes                       | At least 32 characters; protects tenant email secrets                                                                                                                                                                                                                                             |
| `RESEND_ENCRYPTION_KEY_PREVIOUS`       | Unset (optional rotation)           | Unset (optional rotation)   | Unset (optional rotation) | At least 32 characters when set; read, never written; set only during a rotation (section 9, step 1)                                                                                                                                                                                              |
| `NEXT_PUBLIC_APP_URL`                  | Yes                                 | Yes                         | Yes                       | App canonical origin                                                                                                                                                                                                                                                                              |
| `NEXT_PUBLIC_SITE_URL`                 | Yes                                 | Yes                         | Yes                       | Same origin as the app unless a split site exists                                                                                                                                                                                                                                                 |
| `NEXT_PUBLIC_MAIN_DOMAIN`              | Yes                                 | Yes                         | Yes                       | `asymmetric.al`                                                                                                                                                                                                                                                                                   |
| `PAYLOAD_SECRET`                       | Yes                                 | No                          | No                        | Required by admin Web Studio outside local/test                                                                                                                                                                                                                                                   |
| `PAYLOAD_DATABASE_URI`                 | Yes                                 | No                          | No                        | Restricted `cms_runtime` login via the development session pooler; verify-full.                                                                                                                                                                                                                   |
| `PAYLOAD_DATABASE_SSL_CA`              | Yes                                 | No                          | No                        | Development database CA.                                                                                                                                                                                                                                                                          |
| `INNGEST_EVENT_KEY`                    | Yes                                 | Yes                         | Yes                       | From Inngest Production; server-side event publishing.                                                                                                                                                                                                                                            |
| `INNGEST_SIGNING_KEY`                  | Yes                                 | Yes                         | Yes                       | From Inngest Production; verifies signed requests.                                                                                                                                                                                                                                                |
| `PAYLOAD_DATABASE_POOL_MAX`            | Optional                            | No                          | No                        | Optional Payload Postgres pool override; hosted runtime defaults to `2`                                                                                                                                                                                                                           |
| `NEXT_PUBLIC_DONOR_URL`                | Yes                                 | No                          | No                        | `https://donor.asymmetric.al` for Web Studio previews                                                                                                                                                                                                                                             |
| `DONOR_APP_URL`                        | Yes                                 | No                          | No                        | Server-side donor origin for Web Studio previews                                                                                                                                                                                                                                                  |

Production Stripe webhook endpoints (`<prefix>` as in section 5.5):

| App   | Endpoint URL                                                                                                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin | `https://admin.asymmetric.al<prefix>/api/webhooks/stripe-connect` (event destination: events from your account, thin payload, Accounts v2 account events; uses `STRIPE_CONNECT_WEBHOOK_SECRET`) |
| Admin | `https://admin.asymmetric.al<prefix>/api/webhooks/stripe-payment-events` (connected accounts' payment events, snapshot payload; uses `STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET`)                    |

The legacy `/api/webhooks/stripe` endpoint on admin, donor and missionary, with its `payment_intent.*` and `charge.refunded` subscription, was retired in AL-2681 part C-2b; delete it in Stripe. The `/api/webhooks/stripe-connect` destination takes Accounts v2 account events as thin payloads, and its signing secret goes only in `STRIPE_CONNECT_WEBHOOK_SECRET` on the admin app. The `/api/webhooks/stripe-payment-events` destination takes the settings and event types listed in section 5.5. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.

Production Resend webhook endpoint (`<prefix>` as in section 5.5; with a
prefix, give this address as the workflow's `endpoint`, whose default has
none):

| App   | Endpoint URL                                                    |
| ----- | --------------------------------------------------------------- |
| Admin | `https://admin.asymmetric.al<prefix>/api/email/webhooks/resend` |

The Resend webhook secret must come from Resend's webhook configuration for the
endpoint above. Use the guarded manual workflow
`Configure Resend Production Webhook` to create or update the endpoint, mask the
returned `whsec_...` signing secret, and sync that value into all three Vercel
Production projects as `RESEND_WEBHOOK_SECRET`. It requires typing
`configure-resend-production-webhook` and defaults to dry-run.

An organization that receives mail through its own Resend account has a second
endpoint, `https://admin.asymmetric.al<prefix>/api/email/webhooks/resend/connection?id=<id>`,
with an id of its own. An administrator of that organization enters it in their
Resend account. Its signing secret is stored sealed in the database, never in
Vercel, and this workflow does not touch it. The endpoint answers `503` until
`RESEND_RECEIVING_ENABLED` is `true`.

Local equivalent for inspection only when `RESEND_API_KEY` is available in the
shell:

```bash
bun run configure:resend-production-webhook -- --dry-run
```

Verify production readiness without printing secret values:

```bash
bun run verify:vercel-production -- --commit <sha>
```

The verifier inventories Production names, checks readable values, the branch configuration, READY deployments and `/api/health` at the requested commit. At the first release CLI 66.6.0 returned the marker `[SENSITIVE]` for values it could not read. The verifier treated the marker as a value and exited BLOCKED (1), although the three deployments and their health matched. Since #2758 it accepts the marker, in either letter case, for a variable whose type is sensitive, and reports it only where the type is not sensitive or cannot be confirmed. Record its actual result, check both Inngest names separately, and follow the independent checks in [step 7](./release-job.md#switching-it-on); do not dismiss missing names or other failures.

Inventory Vercel environment variable names without values:

```bash
bun run verify:vercel-env-inventory -- --environments production,preview,development,core-development
```

Use this before provider or observability work to confirm which names exist in
Production, Preview, Development, and the `core-development` custom environment without
printing secrets.

After the real provider values exist as GitHub repository secrets, sync them to
all three Vercel Production projects with the guarded manual workflow
`Sync Vercel Production Env`. It requires typing `sync-production-env` and
defaults to dry-run. The workflow reads these GitHub secret names:

- `STRIPE_SECRET_KEY`
- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
- `SENTRY_DSN`
- `NEXT_PUBLIC_SENTRY_DSN`
- `SENTRY_AUTH_TOKEN` (targeted only when source map upload is required)
- `RESEND_API_KEY`
- `RESEND_ENCRYPTION_KEY`
- `VERCEL_TOKEN`

`RESEND_WEBHOOK_SECRET` is intentionally not required for the default full sync
because the guarded `Configure Resend Production Webhook` workflow sources that
value directly from Resend and writes it to Vercel Production without storing it
as a GitHub repository secret. `SENTRY_AUTH_TOKEN` is also targeted-only because
runtime Sentry DSNs do not require source map upload. The sync script supports
`--keys RESEND_WEBHOOK_SECRET` and `--keys SENTRY_AUTH_TOKEN` for those handoff
paths.

Local equivalent:

```bash
bun run sync:vercel-production-env -- --dry-run
bun run sync:vercel-production-env
```

For a known-good GitHub secret that already exists, the workflow also supports
targeted backfill with the optional `only_keys` input. Use GitHub secret input
names, not Vercel env names. Targeted sync does not prove Production readiness;
the default full sync and `bun run verify:vercel-production -- --commit <sha>`
remain the release gates.

Example targeted dry-run/write for the existing Resend API key:

```bash
bun run sync:vercel-production-env -- --dry-run --keys RESEND_API_KEY
bun run sync:vercel-production-env -- --keys RESEND_API_KEY
```

Do not hand-enter or invent `RESEND_WEBHOOK_SECRET`. If it is missing, run
`Configure Resend Production Webhook` dry-run first and then write mode after
the dry-run confirms the endpoint action.

If source map upload is required, add a Sentry auth token as a GitHub secret and
sync it without printing the value:

```bash
bun run sync:vercel-production-env -- --dry-run --keys SENTRY_AUTH_TOKEN
bun run sync:vercel-production-env -- --keys SENTRY_AUTH_TOKEN
```

Do not include `SENTRY_AUTH_TOKEN` in evidence output; record only that the name
exists and whether `bun run verify:sentry-release` passed.

### 5.8 Dashboards under paths (`CORE_SERVE_UNDER_PATHS`)

Keep the build switch and front-routing runtime variables unset across Local, Preview, `core-development` and Production. The table describes the dormant build and its isolated test configuration. Keep these settings server-only.

| Variable                     | Scope             | Admin                     | Donor | Missionary                | Notes                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------------- | ------------------------- | ----- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CORE_SERVE_UNDER_PATHS`     | Build             | Unset everywhere          | Unset | Unset                     | `0` or unset off; `1` enables `/admin` and `/missionary` base paths and front routing; any other nonempty value fails the build, including on Production.                                                                                                                                                        |
| `FRONT_STAMP_KEY_ADMIN`      | Runtime           | No                        | Unset | No                        | Server-only >=32 UTF-8 byte HMAC signing key used by the donor front when stamping requests to `apps/admin`.                                                                                                                                                                                                     |
| `FRONT_STAMP_KEY_MISSIONARY` | Runtime           | No                        | Unset | No                        | Server-only >=32 UTF-8 byte HMAC signing key used by the donor front when stamping requests to `apps/missionary`.                                                                                                                                                                                                |
| `FRONT_STAMP_KEY`            | Runtime           | Unset                     | No    | Unset                     | Server-only >=32 UTF-8 byte HMAC verification key on each dashboard matching its front signing key; absent or short refuses all stamped traffic. On the staff project it also verifies the front's `/admin` stamp for the assistant's cookie-carrying writes (`packages/eve-runtime/src/admin-session-auth.ts`). |
| `FRONT_STAMP_KEY_PREVIOUS`   | Runtime           | Unset (optional rotation) | No    | Unset (optional rotation) | Server-only >=32 UTF-8 byte previous verification key for rotation; verifies only, never signs, and never rescues an absent or short `FRONT_STAMP_KEY`. The assistant's service accepts it the same way.                                                                                                         |
| `FRONT_ADMIN_ORIGIN`         | Build and runtime | No                        | Unset | No                        | Server-only canonical upstream origin of the staff dashboard (`https://...` or loopback `http://localhost:...`, `http://127.x.x.x:...`, `http://[::1]:...`). With `CORE_SERVE_UNDER_PATHS=1` the donor build needs it too; a change needs a donor rebuild.                                                       |
| `FRONT_MISSIONARY_ORIGIN`    | Build and runtime | No                        | Unset | No                        | Server-only canonical upstream origin of the missionary dashboard (`https://...` or loopback `http://...`). With `CORE_SERVE_UNDER_PATHS=1` the donor build needs it too; a change needs a donor rebuild.                                                                                                        |

The isolated under-paths build exercises signed forwarding and dashboard admission. Under the December decision, staff and missionaries use Core origins. An organization’s verified home name grants access only to its public website.

`FRONT_ADMIN_ORIGIN` and `FRONT_MISSIONARY_ORIGIN` are checked whenever they
hold a non-empty value, whether or not `CORE_SERVE_UNDER_PATHS` is on. When the
shared environment schema loads, it refuses a value that is not exactly an
origin: `https://`, or `http://` only on `localhost`, `127.x.x.x` or `[::1]`;
a path, a trailing `/`, upper case or the default port is refused
(`packages/env/src/schema.ts:258-271`, `packages/env/src/front-origin.ts:22-32`,
`tests/unit/front/front-stamp.test.ts:236-271`). An empty value counts as unset
(`schema.ts:454`), and `SKIP_ENV_VALIDATION=1` or `true` skips the check
(`schema.ts:451-453`). With the switch on, the front also answers `404` on a
dashboard's paths while its origin is missing or refused
(`packages/auth/front.ts:184-185,264-266`).

With the switch on, the donor app's build also reads both origins, for the two
`beforeFiles` rewrites that send the dashboards' static files
(`/admin/_next/…` and `/missionary/_next/…` made of plain segments only, never
an empty, `.` or `..` one) to them (`serveUnderPathsDonorRewrites` in
`scripts/release/serve-under-paths.mjs`). A
missing or invalid origin fails the donor build, naming the variable and never
its value, by the same rule as the schema (copied as `frontUpstreamOrigin` and
pinned equal by `tests/unit/front/serve-under-paths.test.ts`). The rewrites are
fixed at build, so a change of either origin needs a donor rebuild; both names
are part of the donor's build hash (`apps/donor/turbo.json`). With the switch
off the build reads neither and adds no rewrite.

On the staff project, `FRONT_STAMP_KEY` and `FRONT_STAMP_KEY_PREVIOUS` also
serve the assistant's service, which does not run the staff proxy: a
cookie-carrying write whose `/admin` stamp verifies, with the stamped scheme
equal to the request's and `x-forwarded-host` absent or naming the stamped host
or the request's own host, is judged same-origin against the stamped host
instead of the staff address (`verifiedStampedOriginForRequest` in
`packages/auth/front-stamp.ts`). With the key unset, as everywhere today, no
stamp verifies and the service's rule is unchanged.

A front and its two upstreams use one scheme. A dashboard judges a write
against `requestOrigin`, its own request's scheme joined to the stamped `host`
(`packages/auth/request-headers.ts:10-24`), and compares that with the
browser's `Origin` for API writes (`packages/auth/mutation-admission.ts:54`),
sign-out (`packages/api/src/auth/signout.ts:135-157`) and Web Studio's REST
writes (`apps/admin/src/cms/web-studio-api-route.ts:43-67`). A front on
`https:` in front of a loopback `http:` upstream therefore refuses a real
person's API writes, sign-out and Web Studio REST writes: it fails closed.
Server actions still pass, because Next.js compares only the host of `Origin`
with `x-forwarded-host` or `host`
([Next.js Server Actions configuration](../../.next-docs/app/api-reference/config/next-config-js/serverActions.mdx)).

The release script's `check` step reads the migration health route under the
app's base path (`/admin/api/health/migrations`,
`/missionary/api/health/migrations`) only when its own environment carries
`CORE_SERVE_UNDER_PATHS=1`, read as the build reads it; the donor reads the
root either way (`scripts/release/serve-under-paths.mjs:101-103`,
`scripts/release/vercel-release.mjs:724-728`). For a preview built on:
`CORE_SERVE_UNDER_PATHS=1 VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET=<secret> node scripts/release/vercel-release.mjs check --app admin --url https://<preview>`,
with the project's own bypass secret in place of `<secret>`
(`VERCEL_MISSIONARY_AUTOMATION_BYPASS_SECRET` for `--app missionary`,
`VERCEL_DONOR_AUTOMATION_BYPASS_SECRET` for `--app donor`;
`vercel-release.mjs:31-35`); without it the check fails closed.
For the two dashboards a wrong statement fails closed: the check passes only
on the migration handler's own answer and follows no redirect
(`vercel-release.mjs:353,409`). The protected migration-health detail reports the built
switch state even on the donor project, whose health URL never changes.

#### Release configuration

Keep `CORE_SERVE_UNDER_PATHS` off. On each environment, compare the approved donor-account, staff and missionary Core hosts to the three surface mappings. Check the server-only `SUPABASE_SECRET_KEY` is present on all three Vercel projects by name only. Recovery, registration and invitations need it with the switch off. The readiness check is `vercel-production-readiness.mjs`. Keep the provider's “Password changed” notification off and verify the protected doorway headers on hosting.

With the routing switch off, the owner still enables Supabase Auth’s `security_sb_forwarded_for_enabled` in each hosted project so the provider counts sign-ins by the forwarded visitor address. See [sign-in limits](../security/sign-in-limits.md). For local HTTP links on loopback or `*.localhost`, set `CORE_LOCAL_NAME_PORT` to the local app port when the host has no explicit port. An explicit port takes precedence.

Use the [Core surface host checks](release-job.md#the-core-surface-hosts) for each release. Global sign-out was a one-time step for release 11. Do not repeat it. Use the [operator runbook](platform-operators.md#recovery) for incident recovery.

### 5.9 The operator area's operations address (`OPERATIONS_NAMES`)

The operator area (`/operator` in Mission Control, AL-2675 WP2c part 2a)
answers only on an operations address: a request with no front header whose
`host`, and `x-forwarded-host` when present, equals an entry of this list
after stripping ASCII spaces and tabs at both ends and lower-casing ASCII
`A-Z` only. Read at run time by the staff proxy and the operator page, never
at build; not in any build hash. Never expose it with a `NEXT_PUBLIC_` prefix.

| Variable           | Scope   | Admin                                     | Donor | Missionary | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | ------- | ----------------------------------------- | ----- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPERATIONS_NAMES` | Runtime | Production and development; Preview unset | No    | No         | Server-only comma-separated bare `host[:port]` entries (ASCII letters, digits, `-` and `.`, no leading, trailing or doubled dot, optional `:` and 1-5 digits; no scheme, path, wildcard or space inside). Unset, empty or with no valid entry: the area answers `404` on every host (`403` to a request without a front header while `CORE_SERVE_UNDER_PATHS=1`). An invalid entry is ignored and `[operator] OPERATIONS_NAMES is invalid` is logged once, with no value; the schema refuses it at start-up. |

With `CORE_SERVE_UNDER_PATHS=1` an operations address also admits an
operator's sign-in without a front header (`/admin/login`, its callback and
sign-out), and every sign-in there lands on `/admin/operator`
([ADR 0018](../../packages/auth/docs/adr/0018-operator-area-admission-and-mfa.md),
decision 13).

Set it on the staff Vercel project for Production and for the development
environment, leave Preview unset, and redeploy; the release owner's runbook is
[platform operators](platform-operators.md#hosted-prerequisites-for-the-operator-area).

### 5.10 Donor account addresses (`DONOR_ACCOUNT_ZONE`)

Each organization's donor account has its own address, `<label>.<zone>`. Set the
zone before building and running the donor app. Unset, no such address exists: the shared
address and every other address in use answer as they did before the variable,
and a name two or more labels below a Core name answers `503`
([ADR 0024](../../packages/auth/docs/adr/0024-the-donor-account-address-names-the-organization.md)).

Leave both `DONOR_ACCOUNT_ZONE` and `donor_account_zone` unset in every
environment until the release that gives each organization's donor account
its own login is live and is the oldest release you would roll back to.
The values below apply only after that point.

| Environment | Value on the `donor` project               |
| ----------- | ------------------------------------------ |
| Production  | `donor.asymmetric.al`                      |
| Development | `development-donor.asymmetric.al`          |
| Preview     | Unset: `*.vercel.app` has no second level  |
| Local       | `account.localhost:<donor port>`, optional |

The admin and missionary projects do not need it. One bare lower-case host, with
a port only under `localhost`.

Register each organization's donor account address separately with the payment provider before offering wallet payments there.

Once the release condition is met, follow these steps in order, starting with development.

1. Release the app and the migration that adds `private.donor_account_names`
   with the variable unset. Nothing changes for anybody. Read the labels back
   from `private.donor_account_names`: one current label per organization.
2. Add the wildcard `*.<zone>` to the `donor` project (Settings, Domains), for
   development to its custom environment.
3. Open the team's Domains page, select the domain, then DNS Records. Choose
   "Set up Vercel DNS" if adding the wildcard has not switched it on already.
   Keep the nameservers at the registrar as they are.
4. At the DNS provider, delegate only the certificate check to Vercel: two `NS`
   records for `_acme-challenge.<zone>`, to `ns1.vercel-dns.com.` and
   `ns2.vercel-dns.com.`. The records must stay, because each renewal needs
   them. From then on no other provider can issue a certificate through that
   name. Skip this step if the domain already uses Vercel's nameservers.
5. At the DNS provider, add the wildcard `CNAME` for `*.<zone>` to the value the
   project's Domains page shows. The zone's own record stays as it is.
6. Wait until Vercel shows the wildcard as valid with a certificate. Then open
   one organization's address over HTTPS. Until step 8 it answers `503`.
7. In the Turnstile widget of this environment, check that the zone's own name
   is an allowed hostname. It covers every name below it, so one entry is
   enough.
8. Set `DONOR_ACCOUNT_ZONE` on the `donor` project for this environment and
   redeploy the donor app.
9. Check one organization's address, an unknown name under the zone (`404`), the
   shared address, and the donor link on one organization's website. Sign
   in on the shared address as a donor of one organization. The browser
   should open that organization's address and ask for a separate sign-in.
10. Last, add `donor_account_zone` with the same value to this environment's entry
    in `scripts/release/core-surface-hosts.json` and release. The release writes
    it to `private.core_surface_hosts.account_zone` and reads it back
    ([release job](release-job.md#the-core-surface-hosts)). It refuses a zone
    with a port, under `localhost` or outside Core's own names before it changes
    the database. From then on new donor links open on the organization's own
    address.
11. Ask for a recovery link on one organization's address and for the account
    address on the shared one, and check that both mails name that address.

Keep that order. The release writes the zone before it deploys the apps, so the
variable must be live and the addresses must answer first. A link mailed the
other way round would open on an address that answers `503`. Between steps 8 and
10 donor links still open on the shared address, and "Email me the address of my
account" there answers as always but sends nothing.

Choose a quiet hour for steps 8 to 10 and do them in one go. A person who starts
to create an account from a checkout during those steps, and finishes it from the
email, can land on the donor portal instead of the checkout. No gift is lost: it
stays in the browser tab where it was begun, and the person can go on there.

On these addresses a donor signs in with a link or a code by mail. The auth
server counts those sign-ins for each internet address, over all organizations:
30 at once, then one every ten seconds. Many donors at one event share one
address, so before step 8 set the auth server's `rate_limit_verify` to 300 (Auth,
Rate Limits, token verifications), which then allows one every second. A person
above the limit is asked to wait a minute, and the same link or code works then.

Development has no entry in that file: until WP11 it uses the production
release's database, so steps 10 and 11 are for production, and links that
development mails open on the production names.

Links that were mailed before step 10 keep working on the shared address until
they expire. The longest donor link lives one hour.

The way back below holds only until the first donor has a separate login for an
organization. From then on both settings stay, nobody goes back to a release
without separate logins, and a fault is repaired forward.

Before that, go back in the reverse order. First remove `donor_account_zone`
from the file and release: new links lead to the shared address again, and a
link already mailed to an organization's own address stops working, so the
person asks for a new one. Then unset the variable and redeploy the donor app.
An older release does not clear the zone, because it does not know the column,
so clear it with this release first.

The addresses then answer `503` and the shared address works as before.
Website pages loaded before the change still lead to an organization's
address. Reload those pages to get links to the shared address. A person
signed in only at an organization signs in again on the shared address. The DNS records, the
certificate and the labels stay. The down file of the migration keeps the labels
too, so an address never passes to another organization while its own exists.

This way back ends with the first donor login of its own: see
[5.11](#511-auth-server-settings-and-donor-logins).

See Vercel's
[wildcard domains with an external DNS provider](https://vercel.com/docs/domains/working-with-domains/add-a-domain#use-wildcard-domains-with-an-external-dns-provider)
and Cloudflare's
[hostname management](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/).

#### Move existing donor accounts

Once the release with separate logins is the oldest rollback target, the zone
is live and the organization has tested its own address, its administrator
tells donors where to sign in, to request a link by email and to set a new
password if needed. The platform operator then runs one organization at a
time. The command sends no mail.

Use the same database settings as the giving backfill, `BACKFILL_DATABASE_URL`
and, for a hosted project, `BACKFILL_SUPABASE_PROJECT_REF`. Set
`DONOR_ACCOUNT_ZONE` to the deployed zone. For apply, supply the matching
`NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` through the operator's
secret store. Never pass a credential as an argument.

Set `DONOR_ADDRESS` to the organization's current donor hostname, for example
`example.give.example.org`. Verify it independently with the administrator.
Use the hostname alone, without a scheme, path or trailing slash.

For each `--apply`, including a return, set `OPERATOR` to the identifier of
the person running the command and `REASON` to the reason for this run.
Both values must be nonblank, at most 500 characters each and free of
control characters. Leave out email addresses, donor names and secrets.
The command prints counts only.

```sh
bun --no-env-file scripts/db/move-donor-accounts.mjs --tenant-id "$ORGANIZATION_ID"
bun --no-env-file scripts/db/move-donor-accounts.mjs --tenant-id "$ORGANIZATION_ID" --address "$DONOR_ADDRESS" --apply --actor "$OPERATOR" --reason "$REASON"
```

The first command only previews counts. Review them before applying. Each
account counts under its first hold reason. A donor with only this account
keeps the same login. A donor at several organizations or with another role
gets a separate login for this organization. Existing passwords stay with
their original logins. The count `left` includes holds and unfinished moves.

- For `zone_unset` or `no_address`, finish the donor address setup.
  For `zone_differs` or `address_differs`, verify the deployed zone, the
  organization ID and the current donor hostname before continuing.
- For `open_gift`, let payment or setup finish. A gift with a declined card
  can still be paid and closes by itself after seven days. Staff must link
  received or refunded gifts that have no donor record. For `open_upload`,
  `open_address_change` or `unfinished_link`, let the upload, change, claim,
  proof or sign-in finish or expire. For `invited`, let the invitation to
  this mailbox be accepted or expire, or have it withdrawn. It can come from
  any organization.
- For `no_mailbox`, have the donor verify the mailbox. For `another_login`,
  check which login already holds the account or mailbox. A return is also held with
  this reason once the account is connected with a further login of the same
  person, because the return would lose that connection. That hold does not end by
  itself: leave the account on its separate login. Never combine
  logins on a mailbox match alone. A donor role can move without a donor
  record. Staff can link the record later.
- `worker_party` and `operator` stay in place. A worker who gives here
  keeps one login for both activities. No staff action is needed. A platform
  operator must use a different mailbox to give.
- For `unfinished_move`, run the apply command again. It clears obsolete
  reservations and leaves any login already created for an old mailbox
  with that mailbox. A retry uses the person's current roles.
- `previous_login_deleted` means the old shared login is gone. The account
  keeps its separate login. Leave it in place and refer the hold to the
  platform operator. A new login with the same mailbox cannot take its place.

A nonzero exit means some work needs attention. `changed` counts accounts
that failed a fresh check or met a lock or time limit. Other accounts can
continue. After a provider refusal the command checks whether the account
is still in place. Three consecutive refusals stop the run. For `stopped`,
check the reported reason. Verify the project's Auth URL and key for
`provider_differs`, the Auth service for `provider_refused` or
`provider_unavailable`, database access for `database_refused`, and the
`BACKFILL_` settings above for `settings_refused`.
Preview again, then repeat the apply command. Check `completed` and `left`.

To return accounts, keep the zone and address live and add `--back` to
both commands. Use the reason for the return on the second command.
Applying the return also clears reservations without a login.
Comments, likes, prayers and fires follow the donor in both directions.
Duplicate reactions become one. Gift records keep their original authors.
A separate login stays open. Its password and any name, telephone or picture
changes stay with it. Staff who give keep their staff role and assignments
in CRM and stay eligible for new ones, also when they opened the donor account
themselves with the same confirmed mailbox. Core cannot connect a donor account
that was never moved with a staff login that never had the same confirmed mailbox. A changed mailbox returns as changed for a same-login
move. For a separate login a mailbox mismatch holds the return until resolved.

Each move and return leaves a separate audit record for the organization,
even when only the sign-in address changes. It records the operator, reason,
case, both login IDs and the donor record ID when linked. The original
record stays after a return or deletion of the old shared login. Previews,
failed transfers and retries that change nothing add no record.

Return all moved accounts before rolling back the migrations, validation
first. Rollback refuses while any account remains moved. It keeps the
previous login and reservation details on bound logins for reuse.

Undo `20270357366802` and `20270357366801` before the rollback of the inbox
cover (`20270357366795`) or of Support replies (`20270357366781`). The move
changes functions of both in place. In another order its rollback fails, and
running those migrations again can show a protected worker's name or address.
If accounts have been moved, repair forward instead.

### 5.11 Auth server settings and donor logins

A donor account may have a login of its own, with a generated address at the
auth server that receives no mail (`20270357366799`). Core mails donors itself.
No donor login depends on one of these settings being right.

Confirming a change of sign-in address, on any app, ends the person's other
sessions before the address changes. If the address is then declined, those
sessions stay ended. The page says only that the address wasn't changed: the
same words for every reason, so it doesn't reveal whether an address has a
login. If the sessions can't be ended, nothing changes and the person can
confirm again.

| Setting at the auth server                          | Wanted                                                                                  | What it gives                                                           | Without it                                                                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Notices about a changed address, password or factor | Off                                                                                     | The auth server sends no mail of its own about a login.                 | A notice about a donor login goes to its generated address and reaches nobody. Core's own mails go on.                 |
| Send Email hook                                     | One that drops every mail                                                               | No mail leaves the auth server, whatever it is asked.                   | The auth server can send its own confirmation of an address change. For a donor login the database refuses the change. |
| Own mail server                                     | None                                                                                    | Nothing: Core's mails go through Core's own mail service.               | The same.                                                                                                              |
| Public sign-ups                                     | Off, once no running release registers through the public call                          | Only the server creates logins.                                         | A login made outside Core belongs to no organization and cannot take a donor login's address.                          |
| Forwarded visitor addresses                         | On                                                                                      | Sign-in limits count each visitor.                                      | All visitors share one limit, and more of them are asked to wait.                                                      |
| `rate_limit_verify`                                 | 300                                                                                     | Many people behind one internet address can sign in at once.            | Some of them are asked to wait.                                                                                        |
| Social sign-in                                      | No provider                                                                             | Nothing for donor logins: one social account belongs to one login only. | Donors sign in by email or password.                                                                                   |
| Single sign-on (SAML)                               | No provider, and no login with `is_sso_user = true`. Check both before setting the zone | Every login is found by its confirmed mailbox.                          | Core does not connect a single sign-on login with the same person's donor logins.                                      |

To go back (5.10) is possible as written there only before the first donor has
a login of its own. Afterwards keep both settings, `donor_account_zone` and
`DONOR_ACCOUNT_ZONE`: without them such a donor cannot sign in, because only the
organization's own address finds that login. The release refuses to take the
zone away while a donor login exists, says how many accounts have one and
writes nothing; it cannot check the variable on the donor app. Changing one zone
for another stays possible. From then on the oldest release to go back to is the
one with separate logins, and a fault is repaired with a new release. Accounts
that were moved to a login of their own can be moved back; accounts that were
created with one cannot.

Deleting a donor login at the auth server, or marking it deleted there, also
deletes the donor's email address from `private.donor_logins`
(`20270357366800`). Both are refused while the login still has an account link or
an active membership: end those first. A donor's password at one organization does not
work at another; the sign-in page there always offers a mail instead.

## 6. Deploy Flows

Production is branch-triggered; preview and development deploys are explicit.
The flows map to deploy targets as follows:

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant PR as PullRequest
    participant Develop as developBranch
    participant Prod as productionBranch
    participant Release as releaseWorkflow
    participant Vercel as Vercel

    Dev->>PR: Open PR (feature branch)
    PR->>Vercel: Label-gated QA preview only (qa-smoke-preview-deploy.yml)
    Note over Vercel: Ordinary previews use development. Migration PRs rehearse only the separate preview database.

    PR->>Develop: Merge/push validated development work
    Develop-->>Vercel: No automatic deploy; explicit checkpoint refreshes development-*.asymmetric.al
    Note over Vercel: Development Supabase project

    Dev->>Prod: Checked fast-forward push with bun run release:production
    Prod-->>Vercel: No Git deployment (apps/*/vercel.json)
    Prod->>Release: Push starts the Release workflow (release.yml)
    Release->>Vercel: After migrations and gates, stage, health-check and promote each affected app (*.asymmetric.al)
    Note over Vercel: Production reads shared development demo data until WP11

    Note over Prod,Develop: Optional best-effort sync for QA/demos
    Prod->>Develop: Merge/cherry-pick (best effort)
```

`develop` may drift from the Production Branch; best-effort sync is performed
before QA/demo cycles. Git deployments are off in every `apps/*/vercel.json`, so a
push to `production` produces no Vercel build of its own; the Release workflow
stages and promotes the apps its plan selects: an app whose own files or a
shared input (anything under `packages/`, among others) changed since the
commit its production domain serves, and any app whose live commit is unknown
or is not an ancestor of the release. An app the plan skips keeps its current
deployment and its old variables. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.

## 7. Playwright `baseURL` Configuration

E2E tests can target different environments using `PLAYWRIGHT_BASE_URL`, configured in [playwright.config.ts](../../playwright.config.ts). In CI, set `PLAYWRIGHT_BASE_URL` to a preview or development URL to run tests against deployed infrastructure instead of localhost.

## 8. Credential Rotation Schedule

| Environment | Service            | Frequency                 | How                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Preview     | Supabase           | Quarterly                 | Rotate shared development keys across ordinary Preview, `core-development` and Production. Refresh previews and development. Follow the Production Supabase row below for deployment. Separately rotate the disposable preview database secrets in GitHub environment `release-preview`.                                                                                 |
| Preview     | Stripe             | Quarterly                 | Roll test-mode keys in Stripe dashboard -> update Vercel Preview env vars -> redeploy existing previews                                                                                                                                                                                                                                                                  |
| Preview     | Sentry             | Quarterly                 | Regenerate DSN -> update Vercel Preview env vars -> redeploy existing previews                                                                                                                                                                                                                                                                                           |
| Development | All services       | Quarterly                 | Rotate in service dashboards -> update Vercel `core-development` scope env vars -> refresh development deployments at the next checkpoint (section 5.3)                                                                                                                                                                                                                  |
| Production  | Supabase           | Quarterly + on compromise | Coordinate with team. Update all scopes that use the development project and refresh development. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged. |
| Production  | Stripe             | Quarterly + on compromise | Roll the keys for the active Stripe mode (test until live cutover) and update Production. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.         |
| Production  | Sentry, Cloudinary | Quarterly + on compromise | Rotate in the provider dashboards and update Vercel Production. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.                                   |
| Production  | Email, PDF         | Quarterly + on compromise | Rotate in the provider dashboard and update Vercel Production. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.                                    |

Cover Supabase, Stripe, Sentry, Cloudinary, email and PDF services where configured. For Inngest rotate only the pair belonging to the affected environment. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.

## 9. If an Environment Is Compromised

1. **Immediately rotate** all credentials for the affected environment in each service dashboard, following the schedule above. `RESEND_ENCRYPTION_KEY` is the exception to “rotate, update, rebuild”: it protects each tenant’s stored Resend API key, and a rebuild with a new value alone leaves every stored key unreadable. Rotate it with the [rotation procedure](../guides/features/resend-integration.md#rotate-resend_encryption_key-critical): stage the new value as `RESEND_ENCRYPTION_KEY_PREVIOUS`, swap the two, re-encrypt the stored keys with the script, remove every deployment built before the swap in every scope that reads the database (previews included), wait the project's longest function duration, and unset the previous value only after a clean scan (the procedure's step 4). The removal and the wait make a late save with the old value less likely and do not rule it out: an older build cannot be made to refuse a write. The procedure's step 5 finds such a save, and it can be recovered only while the old value is still held, so keep it until that check is clean. Each step reads every stored key, so no maintenance window is needed, and a rollback is a change of settings. The stored keys sit in a database that ordinary Preview, `core-development` and, until WP11, Production all read: make each step in every scope that reads it before the next one starts.
2. **Update Vercel environment variables** for the affected scope (preview/development/production) across all three projects: `admin`, `donor`, and `missionary`.
3. **Rebuild** all affected apps. Refresh the custom development environment explicitly. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.
4. **For production compromises**, coordinate with the full team before rotating Stripe live keys (brief webhook downtime expected), and notify affected users if any data was exposed.
5. **Audit access logs** in Supabase, Stripe, and Sentry for the affected incident window.
6. **Document the incident** in a post-mortem.

## 10. Related Documents

See also:

- [Production release guide](./production-release.md) - release controls; record a release-specific rollback/forward-fix plan before deployment
- [docs/ops/deploy-checklist.md](./deploy-checklist.md) - pre-deploy, deploy, and post-deploy smoke tests (T6)
- [docs/ops/scale-observability-reliability.md](./scale-observability-reliability.md) - Phase 11 observability, release-health, and backup/restore runbook
- [README.md](../../README.md) - full local quickstart and monorepo workspace contract
- [supabase/config.toml](../../supabase/config.toml) - local Supabase configuration
