# @asym/env

Shared environment schema package for Asymmetric.al. This package defines the typed `createEnv` contract for variables listed in `.env.example` and exports:

- `serverEnv`: validated server/runtime variables
- `clientEnv`: validated `NEXT_PUBLIC_*` variables
- `runtimeEnvFlags`: deployment context helpers (`NODE_ENV`, `VERCEL_ENV`, `VERCEL_TARGET_ENV`)
- `isProtectedDeployment` / `resolveDeploymentEnvironment`: canonical Vercel target-environment helpers
- `env`: full backward-compatible export (same validated source object)

## Import Examples

```ts
import { serverEnv, clientEnv } from "@asym/env";

const supabaseUrl = clientEnv.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = serverEnv.SUPABASE_SERVICE_ROLE_KEY;
```

## Vercel public deployment signals

`NEXT_PUBLIC_VERCEL_ENV` and `NEXT_PUBLIC_VERCEL_TARGET_ENV` keep SSR and the hydrated client aligned for studio and UI gates. Vercel sets server `VERCEL_*` automatically on hosted builds; when the public keys are unset at `next build`, `@asym/env` falls back to those server values so production cannot silently default to local-only behavior. You can still set the `NEXT_PUBLIC_*` keys explicitly in Vercel project env when you need overrides.

## Requiredness Model

Always required:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or the legacy
  `NEXT_PUBLIC_SUPABASE_ANON_KEY` (at least one)

Conditionally required:

- `SUPABASE_SERVICE_ROLE_KEY`
- `STRIPE_SECRET_KEY`
- `INNGEST_EVENT_KEY`
- `INNGEST_SIGNING_KEY`
- `RESEND_API_KEY`
- `RESEND_WEBHOOK_SECRET`
- `RESEND_ENCRYPTION_KEY`
- `SENTRY_DSN`

These become required for protected deployments (`production`, hosted
`core-development`, and retained legacy `staging`) and remain optional in
local/ordinary preview workflows. Vercel's built-in `development` target is
local-only (`vercel dev`) and is intentionally not protected.

Cloudinary server/client keys are conditionally required only when Cloudinary is enabled in protected deployments.

Asym Postgres owns CRM truth. Do not add `TWENTY_*`, `CRM_SYNC_*`, or
`NEXT_PUBLIC_TWENTY_*` variables. Mission Control CRM reads and writes go
through `@asym/api` against tenant-owned Postgres tables.

`RESEND_ENCRYPTION_KEY_PREVIOUS` is optional and server-only. It is set only
while `RESEND_ENCRYPTION_KEY` rotates: tenant email keys are read with it but
never written with it, and it must be at least 32 characters
(`docs/guides/features/resend-integration.md`).

The `QUICKBOOKS_*` and `XERO_*` variables and `ACCOUNTING_CREDENTIAL_KEY` are
optional in every deployment and server-only. Signing in to QuickBooks Online
from Accounting (#1047) needs the first set and the key, signing in to Xero
(#1048) the second set and the key; while any is missing, Mission Control says
that connecting isn't available yet and refuses before it writes anything.
`QUICKBOOKS_ENVIRONMENT` is `production` or `sandbox` and must match the keys.
`XERO_ENVIRONMENT` takes the same words: `production` never offers Xero's demo
company, and `sandbox` offers nothing else.
`ACCOUNTING_CREDENTIAL_KEY` encrypts the provider's credentials and must be at
least 32 characters. `ACCOUNTING_CREDENTIAL_KEY_PREVIOUS` is set only while that
key rotates: credentials are read with it and never written with it.

When the owner opens program connections, set `AGENT_CONNECTIONS_ISSUER`
on the donor server to the admin app’s origin in the same environment.
A wrong value never stops a build or a start: the address for programs just
stays closed (404) until the value is one of Core’s admin origins, without a
slash at the end.
Keep `AGENT_CONNECTIONS_ENABLED` off on both projects until then.

A boolean setting takes `true` or `false`, and an empty value reads as unset
(`emptyStringAsUndefined`). Unset or empty, each of these reads as `false`
(`optionalBoolean` in `src/schema.ts`):

- `ACCOUNT_CLOSURE_ENABLED`, `DEMO_ONLY_LOGIN`, `GUEST_GIVING_ENABLED`, `PUBLIC_RELEASES_ENABLED`,
  `REPLY_CHECK_SENDING_ENABLED`, `RESEND_RECEIVING_ENABLED`,
  `SUPPORT_ADDRESS_SETUP_ENABLED`, `SETTLEMENT_EVIDENCE_ENABLED`, `AGENT_CONNECTIONS_ENABLED`,
  `SUPPORT_REPLY_SENDING_ENABLED`, `SUPPORT_REQUESTS_ENABLED`,
  `UNSCANNED_FILE_UPLOADS_ENABLED`, `CRM_DUPLICATE_SCAN_ENABLED`,
  `QUICKBOOKS_CONNECT_ENABLED`, `XERO_CONNECT_ENABLED`, `PDF_STUDIO_NATIVE_BUILDER_ENABLED`, `ALLOW_DEMO_ACCOUNTS`,
  `E2E_AUTH_BYPASS`;
- `PAYOUTS_ENABLED`, `PAYOUTS_MANUAL_PROVIDER_ENABLED`,
  `PAYOUTS_WISE_ENABLED`, `PAYOUTS_AIRWALLEX_ENABLED`,
  `PAYOUTS_CURRENCYCLOUD_ENABLED`, `PAYOUTS_CORPAY_ENABLED`,
  `PAYOUTS_STRIPE_GLOBAL_PAYOUTS_ENABLED`, `PAYOUTS_EXECUTION_ENABLED`,
  `PAYOUTS_SANDBOX_ONLY`;
- `NEXT_PUBLIC_EMAIL_STUDIO_LEGACY_UNLAYER_ENABLED`,
  `NEXT_PUBLIC_UNLAYER_WHITE_LABEL`,
  `NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED`,
  `NEXT_PUBLIC_CLOUDINARY_ENABLED`, `NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED`.

Keep `CRM_DUPLICATE_SCAN_ENABLED` off until the duplicate comparison page's
migration (`20270357366777_al514_duplicate_comparison.sql`) and policy for
protected people are live.

`PDF_STUDIO_LEGACY_UNLAYER_FALLBACK_ENABLED` alone reads as `true` when unset
or empty (`optionalBooleanDefaultTrue`). Where validation runs, any other value
of these settings fails and names the variable; `SKIP_ENV_VALIDATION=1` or
`true` skips validation. Code that reads one of them from `process.env` keeps
its own rule: release admission is on only when `PUBLIC_RELEASES_ENABLED` is
exactly `true` (`packages/auth/release-admission.ts`), so any other value reads
as off there.

`DOCRAPTOR_API_KEY` is optional and server-only. DocRaptor examples authenticate with the API key as `user_credentials` or Basic Auth username, so keep it out of `NEXT_PUBLIC_*` variables.

## Migration Policy

| Change                    | Required updates                                                                      | Notes                                                      |
| ------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Add env var               | Update `.env.example`, add schema entry, add `runtimeEnv` mapping, update README/docs | Choose `server` vs `client` based on `NEXT_PUBLIC_` prefix |
| Change validation         | Update `packages/env/src/schema.ts` and docs                                          | Keep changes backwards-compatible when possible            |
| Remove env var            | Remove from `.env.example`, schema, and `runtimeEnv`; document migration              | Coordinate app/package cleanup before removal              |
| Make optional -> required | Update schema + required list + contributor docs                                      | Treat as breaking for local setup/CI expectations          |
| Make required -> optional | Update schema + required list + docs                                                  | Confirm fallback behavior in consuming code                |

Optional client flags include `NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED` (experimental React View Transitions; default off).

## Add a New Env Var

1. Add the variable to `.env.example` with a safe placeholder/default.
2. Add the variable to `server` or `client` in `packages/env/src/schema.ts`.
3. Add the variable to `runtimeEnv` in `packages/env/src/schema.ts`.
4. Update this README and any feature docs that depend on it.
5. Run `bun run --filter @asym/env typecheck` and `bun run --filter @asym/env lint`.

## Skip Validation In CI or Tests

Unit tests (`bun run test:unit`) already set it (`vitest.config.mts`,
`tests/setup/unit-env.ts`). For other commands, prefix them:

```bash
SKIP_ENV_VALIDATION=1 <command>
```

## Where `process.env` Is Allowed

| Location                          | `process.env` allowed? | Reason                                         |
| --------------------------------- | ---------------------- | ---------------------------------------------- |
| `packages/env/src/schema.ts`      | ✅ Yes (required)      | Single source of truth for raw env reads       |
| `scripts/*.mjs`, `scripts/*.ts`   | ✅ Yes                 | Tooling scripts run outside Next.js runtime    |
| `playwright.config.ts`            | ✅ Yes                 | Test runner config, not app runtime            |
| `apps/*/app/**`                   | ❌ No                  | Use `clientEnv` / `serverEnv` from `@asym/env` |
| `packages/*/**` runtime modules   | ❌ No                  | Use `clientEnv` / `serverEnv` from `@asym/env` |
| `packages/*/**` build-time config | ⚠️ Gradual             | Migrate opportunistically; document exceptions |

Documented runtime exception: `packages/auth/e2e-auth.ts` reads `process.env`
directly so it stays edge-safe (see its `getE2EAuthSecret` doc). The second
exception, the legacy `packages/api/src/stripe/webhooks.ts`, was deleted in
AL-2681 part C-2b. Other package runtime modules that read
`process.env` directly (for example `packages/api/src/email/crypto.ts` and the
health routes) are migration debt, not precedent.
