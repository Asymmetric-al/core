# Content policy and security headers

Every page and route of the three apps (`apps/admin`, `apps/donor`,
`apps/missionary`) sends one list of security headers, with routing off and
on. The list lives in `scripts/security/headers.mjs`; each app's
`next.config.ts` starts its `headers()` with `securityHeaderRules(app)` and
sets `poweredByHeader: false`. `tests/unit/front/security-headers.test.ts`
pins every policy in full, so a new host or path fails it until the test
names it too. (AL-2671 N6 part 3, row 3b.)

## The headers

| Header                                | Value                                                            |
| ------------------------------------- | ---------------------------------------------------------------- |
| `Content-Security-Policy-Report-Only` | The app's policy below; reports only, blocks nothing             |
| `X-Content-Type-Options`              | `nosniff`                                                        |
| `Referrer-Policy`                     | `strict-origin-when-cross-origin`                                |
| `Permissions-Policy`                  | `camera=(), microphone=(), geolocation=()`                       |
| `X-Frame-Options`                     | `DENY` (and `frame-ancestors 'none'` in the policy)              |
| `X-DNS-Prefetch-Control`              | `off`; no layout preconnects or prefetches DNS to another origin |

Rules an app adds after the list win on their paths, because Next.js keeps the
last value a path is given: the protected links (`/invite`, `/auth/link`) keep
`no-referrer` and `no-store`. The protected-action doorway also sends its own
enforced nonce policy (`packages/api/src/auth/doorway-page.ts`), which the
report-only policy does not replace. With
routing on, the donor front sends none of the list on `/admin` and
`/missionary`; each dashboard sends its own under its base path.

## The policy

The base policy of every app:

- `default-src 'self'`, `base-uri 'self'`, `object-src 'none'`,
  `form-action 'self'`, `frame-ancestors 'none'`, `frame-src 'none'`.
- `script-src` and `style-src` are `'self' 'unsafe-inline'`, with no nonce:
  Cache Components prerender each page's shell once for every visitor, and a
  nonce would make every page render per request. `next dev` adds
  `'unsafe-eval'` to `script-src`.
- `img-src 'self' data: blob:` and the project's Storage public objects;
  `connect-src 'self'`, the Sentry ingest origin and, in Mission Control and
  the missionary app, the Storage signed upload address. Storage is admitted
  by path on the project's own host only (`STORAGE_PATHS`), never a
  wildcard, and never PostgREST, Auth or Realtime.
- `worker-src blob:`, for the compression worker Sentry Replay builds.
- `report-uri` to the app's own report route, and no `report-to`: with
  `report-to` named, Chromium leaves `report-uri` for the Reporting API,
  whose upload did not arrive within 80 seconds in a local headless run; with
  `report-uri` alone every browser sends each report at once.

No page may make the browser evaluate a string. Zod 4 probes
`new Function("")` when it builds an object schema, and a policy reports the
probe even though Zod catches it, so each app's client entry
(`instrumentation-client.ts`) first imports `@asym/env/zod-jitless`, which
switches Zod's compiled parsers off in the browser.

A host from elsewhere is admitted only on the page that needs it, at every
address the page has (with or without a tenant address or a sub-role):

| App             | Page                  | Added                                                                                        |
| --------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| Mission Control | `/pdf`                | The PDF editor's script and frame (`editor.unlayer.com`)                                     |
| Mission Control | `/mobilize/locations` | The map tiles (`basemaps.cartocdn.com`) for images and connections, and the map worker files |
| Donor           | `/checkout`           | Stripe's scripts, frames and API, and Turnstile's script and frame                           |

The map worker (`/maplibre/*`) reads tiles under the policy its own file's
response carries, so those files get the locations page's policy.

## One document, one policy

A policy belongs to the document: a client-side navigation keeps the policy
of the page the document was loaded at. So each app's layout treats its
policy pages as a segment of their own (`DocumentPolicyBoundary` in
`@asym/auth/tenant-navigation`, beside the tenant's and the donor portal's
segments): a tenant link or the tenant router loads a policy page, and the
page after it, as a new document; any other navigation into or out of one
shows the reload notice and loads the page again, once. The list of policy
pages is `POLICY_PAGE_PATHS` in `packages/auth/policy-pages.mjs`; the header
rules and the two layouts read the same list.

To admit a host on a new page: add the page to `POLICY_PAGE_PATHS`, its hosts
to `PAGE_HOSTS` in `scripts/security/headers.mjs`, and the policy to the
header test. Never widen the base policy for one page.

## Report-only until the reports are read

The policy reports and blocks nothing. A release runs with it, the reports
are read, the policy is corrected where a page needs a source it lacks, and
a later part of N6 (3h) sends it as `Content-Security-Policy`. Until then a
violation costs a report, not a broken page.

## Proof on the production build

`bun run test:e2e:content-policy:production` builds each app against the
Supabase stub and runs `tests/e2e/content-policy.spec.ts` under the fixture
in `tests/e2e/helpers/content-policy.ts`, which fails a test on any violation
a page, a frame or a report shows: the locations map (style, tiles and
worker), the PDF editor's script and frame, the email preview, a captured
error, a Storage image in all three apps and a signed upload in Mission
Control and the missionary app. Three cases cause a violation on purpose (a
direct database read, and an upload from the donor app) and pass only when
the page saw it and its report reached the route and got `204`. The giving
spec runs under the same fixture, so both levels of the giving proof fail on
a violation. `docs/ai/rules/testing.md` has the commands.

## The report route

Each app answers `POST /api/csp-report` (`createPolicyReportHandler`,
`@asym/api/security/policy-report`):

- It takes a report-uri report (`application/csp-report`) or a Reporting API
  batch (`application/reports+json`, which no browser sends while the policy
  names no `report-to`), and nothing else (415).
- It answers `204` with no body; a body that is not a report gets `400`, and a
  body over 64 KiB gets `413`, refused on its declared length before any read
  or as soon as a stream passes the size.
- It stores nothing and reads no database, session or other service.
- It writes one `console.warn` line per request: `[csp-report] <app>`, then
  each directive with the blocked origin, a keyword (`inline`, `eval`) or a
  scheme (`data:`, `blob:`, `chrome-extension:`), each pair once and at most
  five, then `(+n more)`. A directive outside the CSP list and an origin over
  100 characters are written as `other`, so the line stays under about 700
  characters whatever a report holds. It never writes the page's address, a
  path, a query, the policy, a script sample or a person's data.

The proxies (`packages/auth`) admit a report with no sign-in:

- `createAuthMiddleware` passes `/api/csp-report` on before any session or
  bearer read, with the session cookies and any bearer dropped.
- `admitApiMutation` still requires the page's own origin (403 otherwise) and
  takes the two report media types on that exact path only.
- An organization's name admits the path anonymously, after the one name
  lookup every request there makes. With routing on, the dashboards take it
  behind a valid front stamp, and the operations address takes its operator
  pages' own reports.

Chromium sends a report-uri report with `Origin`, `Sec-Fetch-Site:
same-origin`, a `Referer` and the page's cookies (seen on headless Chromium
156), so it passes the same origin check as any other write.

### What a flood of reports costs

Each admitted report costs one proxy run, one function run that reads at most
64 KiB, and one log line of at most about 700 characters; on an
organization's name, also the one name lookup any page request there costs.
It costs no session read and no write. What bounds it:

- A report from another origin, or with no origin to tell, is refused in the
  proxy, before the function runs.
- The body size and the line length are fixed, and a hostile report cannot
  grow either.
- A report-uri report is one request per violation, so a page that violates
  often costs a request each time; the production proof below holds every
  flow it runs to none.
- A sender that forges `Origin` from outside a browser is bounded only by
  the platform's request limits; a rate rule for the path on the hosting
  firewall is the hosted bound if the logs show one.
