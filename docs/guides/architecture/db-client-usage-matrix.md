# DB Client Usage Matrix

Where each Supabase client may be used. The governing rule and its approved
exceptions are in the [data-access boundary](./data-access-boundary.md).

## Import surfaces (`packages/database/package.json` exports)

- Browser: there is no browser database client. Page code reaches data through
  its own app's API, with `ownApiFetch` from `@asym/database/own-api` and the
  hooks and route-backed collections in `@asym/database/hooks` and
  `@asym/database/collections` that call it. The one exception is Storage on
  the project's own host, by path: a public object, or an upload to a signed
  address the app's own route issued.
- Server (request-cookie) client: `@asym/database/supabase/server`
- Service-role admin client: `getAdminClient` / `createAdminClient` from
  `@asym/database/supabase/admin` (server only)

## Matrix

| Code location                         | Browser database client                                                             | Server / admin client                                                                                                                               | Direct `@supabase/*` imports                                                                                     | Enforcement                                                                                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/**` (all app source)            | Forbidden                                                                           | Not script-checked; business data logic still belongs in `packages/api` (a few server modules such as `apps/admin/lib/admin-access.ts` import them) | `@supabase/supabase-js` forbidden                                                                                | `verify:data-boundary` (CI)                                                                                                                                      |
| `apps/*/components/**`, `features/**` | Forbidden                                                                           | Forbidden                                                                                                                                           | Forbidden                                                                                                        | `verify:data-boundary` for the browser client; the rest in the root `eslint.config.mjs` only (editors/root-cwd runs; workspace lint does not load it)            |
| `apps/*/app/api/**` route handlers    | Forbidden                                                                           | Forbidden (except `api/health/route.ts`)                                                                                                            | Forbidden                                                                                                        | ESLint `no-restricted-imports` in `eslint.config.mjs` (ticket `2.2.2`). That root config is not loaded by workspace lint; the CI check is `verify:data-boundary` |
| `packages/ui/**`                      | Forbidden                                                                           | Forbidden                                                                                                                                           | Forbidden                                                                                                        | `verify:data-boundary` for the browser client; the rest in the root `eslint.config.mjs` only                                                                     |
| `packages/api/src/**`                 | Forbidden                                                                           | Allowed; admin client for privileged business operations                                                                                            | `@supabase/ssr` `createServerClient` in request-session helpers (for example `shared/request-session-client.ts`) | `verify:data-boundary` for the browser client; the rest is the data-access boundary rule                                                                         |
| `packages/auth/**`                    | Forbidden; `client-session.ts` reads the session signal and calls the app's own API | Allowed                                                                                                                                             | `@supabase/ssr` and `@supabase/supabase-js` in server modules such as `context.ts` and `middleware.ts`           | `verify:data-boundary` for the browser client; auth boundary (`packages/auth/AGENTS.md`)                                                                         |
| `packages/database/supabase/**`       | Forbidden                                                                           | Defines them                                                                                                                                        | Allowed in server modules                                                                                        | `verify:data-boundary` for the browser client; adapter layer                                                                                                     |

## Quick decision guide

- Browser UI over table rows: a hook in `@asym/database/hooks` that calls a
  route of the app's own API through `ownApiFetch`.
- Browser auth and session: the app's own API, through `@asym/auth` helpers
  such as `client-session.ts`; no page script holds a session.
- Browser Storage: the one named exception. A page may load a public object,
  and send an upload to a signed address its own route issued, on the
  project's own host by path.
- API business logic: keep it in `packages/api/src/**` and re-export it from
  the app route handler.
- New raw `@supabase/*` usage belongs in the server modules of
  `packages/database/supabase/*`, or in `packages/auth`/`packages/api`
  request-session code that needs `createServerClient` with request cookies.
