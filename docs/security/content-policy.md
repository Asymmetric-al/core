# Content policy and security headers

Every page and route of the three apps (`apps/admin`, `apps/donor`,
`apps/missionary`) sends one list of security headers, with routing off and
on. The list lives in `scripts/security/headers.mjs`; each app's
`next.config.ts` starts its `headers()` with `securityHeaderRules(app)` and
sets `poweredByHeader: false`. `tests/unit/front/security-headers.test.ts`
pins every policy in full, so a new host or path fails it until the test
names it too. (AL-2671 N6 part 3, row 3b.)

## The headers

| Header                                | Value                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------- |
| `Content-Security-Policy-Report-Only` | The app's policy below; reports only, blocks nothing                               |
| `X-Content-Type-Options`              | `nosniff`                                                                          |
| `Referrer-Policy`                     | `strict-origin-when-cross-origin`                                                  |
| `Permissions-Policy`                  | `camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=()` |
| `X-Frame-Options`                     | `DENY` (and `frame-ancestors 'none'` in the policy)                                |
| `X-DNS-Prefetch-Control`              | `off`; no layout preconnects or prefetches DNS to another origin                   |

`interest-cohort=()` and `browsing-topics=()` keep the donor app's earlier
opt-out from interest cohorts, under its old and its current name, now on all
three apps. A page that uses a browser permission keeps it for its own origin
on that page only (`PAGE_PERMISSIONS` in `scripts/security/headers.mjs`): the
Mission Control Locations map (`/mobilize/locations`, at every address it
has) sends `geolocation=(self)`, so "Find my location" works there, and every
other page denies it. A search of the three apps and the shared packages for
location, camera and microphone found no other use (`navigator.geolocation`
in `packages/ui/components/primitives/map.tsx`, rendered only by that page).

The donor app no longer sends `X-XSS-Protection: 1; mode=block`: the header
is deprecated and no current browser honours its block mode. While the content
policy is shipped as `Content-Security-Policy-Report-Only`, it provides
rollout monitoring rather than active injection blocking; active script
protection comes from server and client sanitization, strict preview
sandboxing, and enforcing the policy once rollout reports are clean.

A configured Storage address whose host holds a wildcard is refused when the
config is built, before any policy is written. No policy names a Sentry host:
each app sends its errors to its own address (below).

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
  `connect-src 'self'` and, in Mission Control and the missionary app, the
  Storage signed upload address. Storage is admitted by path on the
  project's own host only (`STORAGE_PATHS`), never a wildcard, and never
  PostgREST, Auth or Realtime.
- `worker-src blob:` in Mission Control and the missionary app, for the
  compression worker Sentry Replay builds there. The donor app records no
  replay, so its policy has `worker-src 'none'`.
- `report-uri` to the app's own report route, and no `report-to`: with
  `report-to` named, Chromium leaves `report-uri` for the Reporting API,
  whose upload did not arrive within 80 seconds in a local headless run; with
  `report-uri` alone, in one local headless Chromium run, each report arrived
  at once. Other browsers were not measured.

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
a page, a frame or a report shows, and prints an address in a failure without
its query or fragment: the locations map (style, tiles and worker) and its
"Find my location", with the location denied on another page; the PDF
editor's script and frame; the email preview; a captured error, which must
reach the app's own `/api/monitoring` and from there a local ingest stub as
one new receipt carrying that test's own marker, with no browser request to
the ingest or to `*.sentry.io` from the first navigation on; the person's
avatar from Storage in the missionary app's account menu; a Storage image in
Mission Control, and in the donor app on sign-in, where the donor app's own
host sends a signed-out visitor to its home page and to checkout (the case
checks that it landed there); and a signed upload in Mission Control and the
missionary app. Four cases cause a violation on purpose (a direct database
read in Mission Control and the missionary app, and an upload from the donor
app's sign-in page and from its protected-link doorway, which sends no
referrer) and pass only when the page saw that violation, of that directive
and that blocked origin, its report reached the route and got `204` on the
origin evidence the browser sent, and no other violation happened. Each app
also sends the route, over HTTP, a report of another media type (`415`), from
another origin and with a bearer and no origin (`403`), over the limit (`413`)
and by another method (`405`), and sends the error tunnel each of its
refusals (`403`, `413`, `400`, `405`), each with no body. The report
handler's two `400`s are pinned in unit
tests only. No real request can draw the one for a body it cannot read: the
read fails only when the client's connection breaks in the middle of the body,
and then no answer reaches the client. The giving spec runs under the same
fixture, so both levels of the giving proof fail on a violation.
`docs/ai/rules/testing.md` has the commands.

Not driven yet: the image and upload components that need the media upload
API, which the Supabase stub does not serve (the update uploader and the Web
Studio uploader; the Mission Control and donor image cases still load a
detached image and the uploads are a direct signed `PUT`), for part 3f, which
changes Storage; the donor public website on an organization's name and
checkout itself, which this proof's stub cannot serve (checkout's own hosts
run under the same fixture in the giving spec), for 3h, before the policy
blocks; the native PDF builder, which waits on the owner (3g); and the
test-mode Level 2 giving run, which needs keys a builder does not read.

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

The proxies (`packages/auth`) admit a report with no sign-in, only at the
exact path the request names (`isPolicyReportAddress`), never after decoding
it or dropping a trailing slash, and only through `admitPolicyReport`
(`packages/auth/mutation-admission.ts`):

- `POST` only; another method gets `405` with `Allow: POST`.
- Positive evidence of the page's own origin, or `403`: its own `Origin`;
  `Origin: null`, which a `POST` from a page that sends no referrer carries
  (checkout, the protected links), with `Sec-Fetch-Site: same-origin`; no
  `Origin` with `Sec-Fetch-Site: same-origin`; or its own `Referer`. The
  exception `trustedMutationSource` makes for machine clients (a bearer and no
  cookie) does not apply: the route authenticates nothing.
- One of the two report media types, or `415`.

Every refusal has no body and `no-store`, as do the handler's `413` and its
`400` for a body it cannot read. `createAuthMiddleware` and
`anonymousPassThrough` pass an admitted report on before any session or
bearer read, with the session cookies and any bearer dropped. An
organization's name admits the path anonymously, after the one name lookup
every request there makes. With routing on, the dashboards take it behind a
valid front stamp, and the operations address takes its operator pages' own
reports.

What a browser sends, as measured: in the production proof (headless
Chromium), every report carried the page's own `Origin`, the one from the
protected-link doorway too, which sends no referrer and so sent no
`Referer`; reports from the other pages also carried their own `Referer`, and
an earlier probe (headless Chromium 156) saw `Sec-Fetch-Site: same-origin`
and the page's cookies on them. `Origin: null` with `Sec-Fetch-Site:
same-origin` is what the Fetch standard gives a `POST` from a no-referrer
page; Chromium did not send it, other browsers were not measured, and the
check admits it so that such a report is not lost.

### What a flood of reports costs

Each admitted report costs one proxy run, one function run that reads at most
64 KiB, and one log line of at most about 700 characters. The 64 KiB cap is
the handler's: before it, Next.js buffers the body for the proxy up to its
proxy limit (`proxyClientMaxBodySize`, 10 MB by default). That setting is
for the whole app, not one path, so it stays at its default. With routing
on, a report under `/admin` or `/missionary` crosses two proxies, the
front's and the dashboard's; on an organization's name it also costs the one
name lookup any request there costs. It costs no session read and no write.
What bounds it:

- A report from another origin, with no positive evidence of its own, by
  another method or of another media type is refused in the proxy, before
  the function runs.
- The body size and the line length are fixed, and a hostile report cannot
  grow either.
- A report-uri report is one request per violation, so a page that violates
  often costs a request each time; the production proof below holds every
  flow it runs to none.
- A sender that forges `Origin` from outside a browser is bounded only by
  the platform's request limits; a rate rule for the path on the hosting
  firewall is the hosted bound if the logs show one.

## The error tunnel

The browser SDK of each app sends its errors, sessions and, in Mission
Control and the missionary app, replays to `POST /api/monitoring` on the
page's own origin (under `/admin` or `/missionary` with routing on), never
to Sentry's host (`createErrorTunnel`, `@asym/api/security/error-tunnel`).
The route admits its requests itself; each proxy's matcher leaves out that
path, and `tests/unit/front/front-static-matcher.test.ts` pins every
spelling it leaves out. Next compiles an optional `/_next/data/<build>`
prefix into each matcher, so `/_next/data/<build>/api/monitoring` skips the
proxy too; Next answers that form with `404` before any page, because page
data must end in `.json`, and the form with `.json` still runs the proxy.
The donor catch-all refuses the same path (`isProxySkippedPath`).

- `POST` only; another method gets `405` with `Allow: POST`.
- The page's own origin, by the same evidence as a policy report, or `403`;
  no exception for a machine client.
- With routing on, a dashboard request must carry the front's valid stamp
  for an allowed Core front name, and its origin evidence must name that
  front's whole origin, scheme included, or `403`. A request with no stamp
  is refused on the dashboard's own deployment name too; Mission Control
  alone admits one with no stamp on an operations name
  (`OPERATIONS_NAMES`), from that name's own page.
- The donor app, in both routing modes, admits a Core name on origin
  evidence alone. On an organization's website name it first asks the
  anonymous admission the donor proxy asks (the public release admission
  when that is on, otherwise the verified-name website lookup) and refuses
  with `403` a name that is no longer held, not live, or cannot be looked
  up. These refusals come before the body is read, and nothing is
  forwarded.
- At most 2 MiB, refused on its declared length or as soon as a stream passes
  it (`413`); a body whose first line is not a JSON object gets `400`.
- The envelope must name the configured key (`NEXT_PUBLIC_SENTRY_DSN`)
  exactly; an envelope that names another key or project gets `403`. The
  route then posts the body to that one project's envelope address, with no
  header of the visitor's; no address comes from the request. With no key
  configured it answers `404`.
- Every answer has no body and `no-store`. Sentry's acceptance is `200` and
  its rate limit `429`, each with Sentry's `retry-after` and
  `x-sentry-rate-limits` passed on. An upstream redirect is refused and
  answered `502`, as are a post that fails or times out and any other
  upstream status.

The server drops its own transactions for the route, and the front's proxy
transaction (`middleware POST`) for a request it hands to a dashboard's
tunnel, so a tunnelled error does not trace itself.

Replay stays off the sign-in screens (sign-in, register, password reset,
invitation, auth links and the operator area), each address read as served
and percent-decoded, so `/%6fperator` is one. It is not one of the SDK's
first integrations: it is added once a page that is not a sign-in screen is
shown, and the SDK samples it then (sessions at 0.1 in production, errors at
1.0). A navigation towards a sign-in screen stops it before the screen
renders, and a redirect onto one with no navigation start stops it when the
router writes the address. A stop sends nothing more: the part of the
earlier page not yet sent, and any error buffer, are dropped. After a
sign-in screen, once the router has written the address of a page that is
not one and any pending stop has finished, it starts afresh as a new
replay, sampled again. The operator area is the exception: once a document
has shown it (as its first page, by an address the router writes, or by a
navigation started towards it), Replay stays stopped for the rest of that
document, so no later page in it has a replay, the organization chooser
reached through browser history included. Replay also blocks
`[data-slot='auth-shell']`, `[data-slot='sign-in-backdrop']` and
`[data-slot='operator-area']` in its DOM serializer, so a sign-in subtree or
the operator page that Next.js retains in a hidden `<Activity>` across a
same-layout transition (such as sign-in to the organization chooser) is never
walked in a snapshot or mutation in either session or error-buffer mode. An
error on a sign-in screen or after the operator area has no replay. The donor
app records no replay.

A flood costs what a direct post to Sentry with the public key costs, plus
one function run that reads at most 2 MiB and one upstream post. Sentry's
own allowed-domains filter sees the server now, so the origin check here
takes its place. A replay segment over 2 MiB is lost.

## Content hygiene, downloads, previews and service workers

- **Narrow rich-text sanitization** (`packages/lib/html/sanitize.ts`, rendered
  through `SafeHtml`): uses an explicit allowlist of safe formatting tags and
  attributes instead of the broad HTML profile, stripping inline `style`,
  arbitrary `class` attributes, author-controlled `target` and `rel`
  attributes, `<form>`, form controls (`<input>`, `<button>`, `<textarea>`,
  `<select>`), embeds (`<iframe>`, `<object>`, `<embed>`), event handlers,
  `data-*` attributes, and all `data:` or unsafe URL schemes on `href` and
  `src`.
- **Email image validation and re-encoding** (`packages/api/src/email/assets.ts`):
  validates `templateId` strictly (`/^[a-zA-Z0-9_-]{1,64}$/`, returning `400`
  before any storage call), checks file signatures and filename extensions,
  decodes and re-encodes uploaded PNG, JPEG, GIF, and WebP images through
  `sharp` under a 25-megapixel limit to strip EXIF and trailing polyglot
  bytes, and uploads only the re-encoded bytes with derived extension and
  `contentType`.
- **Inert download headers:** receipt PDF, CRM export, donor receipt, and donor
  statement download routes all send `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, no-store`, and `Content-Disposition: attachment`.
- **Service-Worker refusal:** all three app proxies (`apps/admin/proxy.ts`,
  `apps/donor/proxy.ts`, `apps/missionary/proxy.ts`) include a
  header-conditioned matcher (`has: [{ type: "header", key: "service-worker" }]`)
  covering static assets (`/_next/**`, `/maplibre/**`, root files, error
  tunnel), and configured `next.config.ts` redirects require
  `missing: [{ type: "header", key: "service-worker" }]`, so every
  `Service-Worker` request receives `403`, an empty body,
  `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff` before
  routing, redirects, or authentication work.
- **Closed preview iframes:** the email preview
  (`packages/ui/components/studio/EmailStudioPreview.tsx`) and native PDF
  authoring preview
  (`apps/admin/app/(app)/pdf/native-pdf-document-builder-section.tsx`) render
  `srcDoc` with `sandbox=""` (opaque origin, no scripts, no parent access).
