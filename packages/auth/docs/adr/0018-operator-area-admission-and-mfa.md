# 0018. The operator area: admitted on an operations address, checked again by the page, second factor on Core's server

**Status:** Recorded on 2026-11-26 with WP2c part 2a of the Core CRM, CMS and
database foundation program (AL-2675): rulings Q1, Q2, Q5 and Q7 on part 2a.
It describes the code as it is and ratifies no product intent. Accepted
platform intent is in [`docs/adr/`](../../../../docs/adr/README.md); the
operator list and the shared operator check are part 1's
([runbook](../../../../docs/ops/platform-operators.md)).

**Amended** on 2026-12-01 with AL-2671 N6 pull request 1 (control 1, ruling
6 of the N6 check): decisions 9, 10 and 14. The session cookie is now
`HttpOnly`, so the second factor and the history moved from the browser to
Core's routes on the operations address.

**Amended** on 2026-12-22 with AL-2671 FR-75 (b): decision 15, where a listed
operator who holds no membership lands after signing in.

## Context

Platform commands begin with `platform.require_operator()`, which refuses a
caller who is not on `authz.platform_operators` or whose token's `aal` claim
is not `aal2`. Before this record the product had no screen where an operator
could set up a TOTP factor or pass the challenge, so no session could reach
`aal2` without the break-glass steps of the runbook. `/operator` was an inner
path of the tenant flow, and no application code called
`public.caller_is_platform_operator()`.

## Decisions

### The operations address

1. **The area answers only on an operations address.** A request is on one
   when it carries neither `x-asym-front-stamp` nor `x-asym-front-origin`
   (present at all, valid or not), and its `host`, after stripping ASCII space
   (`0x20`) and tab (`0x09`) at both ends and lower-casing ASCII `A-Z` only,
   equals byte for byte an entry of `OPERATIONS_NAMES` normalized the same
   way, and equals `x-forwarded-host` by the same rule whenever that header is
   present. `String.prototype.trim()` and `toLowerCase()` are not used: they
   fold a no-break space, an ideographic space, a line feed, the Kelvin sign
   and a dotted capital I into characters a listed name could hold.
   `isOperationsAddress` in `operator-area.ts`.

2. **One ASCII-only parser for the variable.** `OPERATIONS_NAMES` is a
   comma-separated list of bare `host[:port]` entries: ASCII letters, digits,
   `-` and `.` in the host, no leading, trailing or doubled dot, and an
   optional `:` with 1-5 digits. `parseOperationsNames` in
   `@asym/env/operations-names` serves both the env schema's refine (every
   entry valid, at least one) and the run-time reader, which still fails
   closed where validation is skipped: an invalid entry is ignored and
   `[operator] OPERATIONS_NAMES is invalid` is logged once per process; unset
   or empty logs `missing` once. No log line carries a value. The variable is
   read at run time only, in the proxy and the page; it is in no build hash.

### The admission in the proxy

3. **`admitOperatorArea` runs first in the admin proxy, before the switch
   test,** and answers `null` for any path that is not the area. A path is
   the area when one of its normalized forms is `/operator` or begins
   `/operator/`, and `/api/operator/*` the same way. The normalization is
   bounded and is the one the Eve gate (`isEvePath`) uses for its page and
   API roots (amended in AL-2910's fix round, which replaced "its raw form,
   or its form decoded once, case-sensitive"):
   - the raw path and each of up to four rounds of decoding; when
     `decodeURIComponent` refuses a bad escape, only the ASCII escapes are
     decoded, so a bad escape under `/operator/` still counts as the area;
   - each with `;` parameters removed from every segment, repeated slashes
     collapsed to one, and ASCII letters folded to lower case;
   - each also counted by its Next.js transport target (amended in
     AL-2910): a form with `.segments/` also counts as the part before each
     `.segments/`, a form ending in `.rsc` also counts with each trailing
     `.rsc` removed, and `/_next/data/<build>/<page>.json` also counts as
     `/<page>`, so `/operator.segments/_full.segment.rsc` and
     `/operator.rsc` are the area;
   - each also counted by the inner path of a tenant or sub-role address;
     inside a tenant address the area answers `404`, and with
     `CORE_SERVE_UNDER_PATHS=1` inside a sub-role address too (decision 4).

   A form encoded five deep is not recognized: Next.js decodes a path once
   to route it, so such a form names no page. Every refusal above is made
   before any cookie is read or any Supabase client is built.

   **Path classification before the session read (AL-2910, lane A2d).**
   The gate runs on every request. Reclassifying the entire prefix at
   every transport marker repeats work as the path grows. In
   `operator-path.ts`, each classification starts with the original path
   and up to four decoded forms. The classifier deduplicates canonical
   forms, collects and sorts transport cuts, and checks direct reach and
   address prefixes separately. These checks can visit a suffix twice.

   Neither a protected root nor an address prefix contains a dot. Every
   transport cut starts at a dot in `.segments/` or `.rsc`. If the shortest
   prefix misses a root, a longer prefix cannot complete it because the
   dot would occupy a position that requires a letter or slash. For a
   direct match the classifier therefore uses the shorter of the prefix
   before the first marker and the path without trailing `.rsc` suffixes.
   It checks the data route's page separately. Address recognition uses
   at most `ADDRESS_HEAD_LENGTH` characters from `tenant-address.ts`.

   The tenant-address and sub-role-address checks cannot take that
   shortcut: the inner path at each cut is decoded up to four more times,
   and a longer cut can open a data route a shorter one cannot. They split
   the inner path at its cuts. An escape never crosses a cut, a dot being
   no part of one, so each round decodes piece by piece: a cut takes
   `decodeURIComponent` while every piece before it decodes, and the ASCII
   escapes otherwise, which gives each cut its own history and at most 31
   histories (1 + 2 + 4 + 8 + 16) over four rounds. Each history is made
   canonical in one pass that records where every cut lands, and each cut
   reuses the stripped end of any suffix run already visited. A cut whose
   rest starts another authority, raw or decoded once, is no address, as
   `parseTenantAddress` says. The scan bounds the number of decoding passes.
   Sorting the cuts and the cost of string operations depend on the runtime.

   `tests/unit/auth/operator-area-comparison.test.ts` compares the new gate
   with `packages/auth/tests/fixtures/unbounded-operator-area.ts` on named
   and seeded paths. Both must give the same facts and answers except for
   the two changes in decision 4. In those cases the new response must
   match the full refusal, and each change must occur at least once.

4. **The order, refusals first, then the session (amended in N5 PR 1, AL-2676, for `/api/operator/*`).**
   - Before any cookie is read or any Supabase client is built: a tenant
     address whose inner path is the area or `/api/operator/*` answers `404`;
     a front header answers `404`; a host that is not an operations address
     answers `404`, or `403` (`frontRefusal()`) with `CORE_SERVE_UNDER_PATHS=1`;
     on `/operator` any method other than `GET` and `HEAD` answers `404`; on
     `/api/operator/*` any method other than `GET`, `HEAD`, and `POST` answers
     `404`, and `POST` must pass `admitApiMutation` (same-origin + JSON media
     type). Each `404` is `frontNotFound()` with an empty body,
     `cache-control: no-store` and `x-robots-tag: noindex`.
   - A write is sent on only at an address `admitApiMutation` reads
     (`checksMutationAt`: one decode leaves a lower-case `/api/` or the
     studio's API, or the path does not decode). The gate names
     `/API/operator/domains`, `/%2561pi/operator/domains` or
     `/api;x/operator/domains` as the operator API, but the check reads none
     of them, so a write there answers `404` before the session (amended in
     AL-2910, lane A2d; until then it skipped the source and media-type
     checks). Widening `admitApiMutation` would change every caller;
     refusing the address changes only the operator API. A read there is
     still held behind the session.
   - With `CORE_SERVE_UNDER_PATHS=1`, every path found behind a sub-role
     address, in any decoded, canonical or transport form
     (`/%7Efinance/operator`, `/%257Efinance/operator`, `/~FINANCE/operator`,
     their `.rsc`, segment and data-route forms), answers `404` as the plain
     `/~finance/operator` does (amended in AL-2910, lane A2d; until then only
     the raw form was refused and the others were held behind the session
     and the operator check). With the switch off they stay held.
   - Missing Supabase configuration answers `503`, empty and `no-store`, with
     one log line naming no value.
   - The session is read as the middleware reads it. With no user, the
     session-cookie module settles any clears for a pre-release cookie or
     an orphaned signal. On `/operator` the response is a `307` to
     `<basePath>/login?next=%2Foperator` on the request's own origin, marked
     with the module's `private, no-cache, no-store, must-revalidate, max-age=0`.
     The operations sign-in page (decision 13) settles the module the same way.
     On `/api/operator/*` the response is JSON with status `401` and code
     `UNAUTHENTICATED`, CDN and Vercel `no-store` headers and `no-referrer`.
     Domain onboarding uses the area's `private, no-store, no-transform, max-age=0`
     unless the response writes cookies, in which case the session-cookie
     module supplies its cache header. The session endpoints use the module's
     cache header for every signed-out response.
   - `caller_is_platform_operator()` on that session: `false` answers the same
     `404`; an error, a non-boolean or a thrown read answers `503` (the code
     only is logged); `true` admits.
   - Cookies and `@supabase/ssr` cache headers that a refresh wrote are
     carried on whichever answer that step gives, so a rotated refresh token
     is never dropped.

5. **What an admitted request carries.** `NextResponse.next` with every
   `x-asym-*` request header removed and the refreshed cookies copied into the
   request, then `Cache-Control: private, no-store, no-transform, max-age=0`,
   `CDN-Cache-Control: no-store`, `Vercel-CDN-Cache-Control: no-store` and
   `Referrer-Policy: no-referrer` on the response. `apps/admin/next.config.ts`
   is not used for these headers: its `headers()` run before the proxy and
   would mark refusals too.

6. **The price of refusing before the session.** A refused `/operator` answers
   an empty `404`, the same for an unknown sub-path and for every refused
   name, while Mission Control's ordinary unknown paths still run the tenant
   flow (a sign-in redirect or a "Page not found" page). No answer says
   whether a refused person is an operator.

7. **`/operator` lies outside the tenant segment** (`OUTSIDE_TENANT_SEGMENT_ROOTS`),
   so no link, redirect or chooser gives it a tenant. In the missionary
   workspace `/operator` is now an outside path with no page: a signed-out
   visitor goes to sign-in, a signed-in missionary gets the app's not-found
   page, and `/<tenant>/operator` redirects to `/operator`.

### The page's own check

8. **The page blocks: `export const instant = false`.** `readOperatorAdmission`
   (`operator-area-server.ts`, React `cache()` per request) first awaits
   `connection()`, so the page renders only for a request and is never
   prefetched or prerendered (a runtime prerender would otherwise resolve
   `headers()` and reach Supabase's clock), then reads `headers()`
   and the session through `@asym/database/supabase/server`, and both
   `generateMetadata` and the page await it before anything renders. A
   refusal calls `notFound()` before any output, so it is a `404` and not a
   streamed `200`, and no prerendered shell can show "Operator area". It
   refuses when any `PAGE_SCOPE_HEADERS` entry or any `x-asym-front-*` header
   is present, when the host is not an operations address, when there is no
   user, and when `caller_is_platform_operator()` is not strictly `true`. A
   `catch` calls `unstable_rethrow` first
   ([0013](0013-request-cookies-and-nextjs-caching.md)). The page lives in
   `app/(operator)`, outside `(app)`: no Mission Control shell, no document
   scope, no `'use cache'`, no `loading.tsx`.

### The second factor, on Core's server

9. **Enrolment and the challenge go through Core's routes on the operations
   address (amended by N6 pull request 1).** No page script holds a session
   the provider accepts, so the area's screens call `/api/operator/mfa` (the
   state), `/api/operator/mfa/enrol`, `/api/operator/mfa/verify`,
   `/api/operator/mfa/remove` and `/api/operator/history` (decision 14)
   through `operator-mfa-client.ts`. `admitOperatorArea` admits these paths
   by decision 4's API rules: `POST` is accepted and
   passes `admitApiMutation` first; a signed-out request answers `401` marked
   with the session-cookie module's
   `private, no-cache, no-store, must-revalidate, max-age=0`, with
   `CDN-Cache-Control` and `Vercel-CDN-Cache-Control` `no-store` and
   `Referrer-Policy: no-referrer` as on the admitted answer, instead of the
   redirect; and any method but `GET`, `HEAD` and `POST` answers `404`. Each
   handler (`packages/api/src/operator/mfa.ts`, `history.ts`) checks the
   operations address again and answers `404` to the front's or a page
   scope's headers, as `operator-area-server.ts` does, then reads the session
   and `caller_is_platform_operator()` again, before it reads the body, on
   the request's own session client, which writes the `aal2` session and
   every refresh back through the one session-cookie module. The state
   handler re-reads the factor list and the session's level on every call.
   Enrolment, verification and removal (Cancel is the removal of the
   pending factor) change the provider only inside one section per operator
   account, decision 11's lease: each reads the factor list and the level
   and refuses before it takes the lease, then, holding it, reads them again
   immediately before every call that changes the provider. With a verified
   factor on the account, enrolment and removal need `aal2`, and so does the
   verification of a factor that is not yet verified; a refusal is `403`
   before any such call. While no factor is verified, at most one enrolment
   is pending: a new start removes the pending one under the lease, then
   enrols, at `aal1` too, to a caller `caller_is_platform_operator()`
   admits. When a pending factor is verified, every other factor still
   pending at that moment is removed. A factor id that is not among the
   caller's own answers `404`, as an unknown one does, before any code is
   judged. Every provider call of a request ends at the latest thirty
   seconds after the request began (an abort signal on the session client's
   fetch), well inside the lease's two minutes. A request that finds the
   lease held answers `409`, changes nothing, and the screen re-reads. The
   challenge and the
   verification are one provider call (`challengeAndVerify`), so both come
   from one address. The provider now sees the server, so its per-address
   MFA limit no longer tells visitors apart. Inside the section, `/verify`
   first counts the operator's refused codes (addendum 1, A6, ruled): every
   refusal the provider judged writes one `public.audit_logs` row with no
   organization (`operator_mfa_code_refused`: the operator's id, the time,
   the visitor's address block; never the code), and ten such rows in the
   past hour or thirty in the past day answer `429` before any code is
   judged, a correct one too; with room in the hour a correct code is
   judged. A count that cannot be read answers `503`. It then takes an
   attempt in Core's own windows (`takeSignInAttempt`) under keys of its
   own, `operator-totp:` with the operator's id and with the visitor's
   address, which no sign-in can name (the sign-in route takes only an
   email address): thirty per fifteen minutes per address. It keeps the
   attempt spent after any refusal the provider judged and gives it back
   after a success or when the provider was unreachable or answered `5xx`,
   and the visitor's address is forwarded to the provider
   (`visitorForwardingFetch`). A code of other than six digits
   is refused before any of this. The TOTP secret and QR cross Core's server
   once, in `/enrol`'s answer, marked
   `private, no-cache, no-store, must-revalidate, max-age=0`; no handler
   logs, caches, stores or reports a body, a secret, a URI or a code. In the
   browser the secret lives only in the enrolment panel's `useState`, is
   cleared on success, Cancel (which removes the
   unverified factor), sign-out and unmount, and the QR code, the key and
   each code field carry `data-sentry-block`. The QR is drawn from Auth's
   SVG, trimmed and URL-encoded: Auth answers raw SVG text ending with a
   newline, which `next/image` refuses. The key sits in a fieldset named
   "Key"; ARIA prohibits naming the `code` element itself. Auth's messages
   are never shown; each known error code maps to a fixed text, and
   `insufficient_aal` re-reads the state.

10. **The state, in strict order,** from the live factor list
    (`mfa.listFactors()`, which reads the user from Auth) and the session's
    level (`getAuthenticatorAssuranceLevel()`, which decodes the session
    token the server holds, for the answer only), both read by the
    `/api/operator/mfa` handler: no verified TOTP factor means enrolment,
    after a session refresh if the level still says `aal2` (a factor removed
    in another tab or by the release owner); a verified factor below `aal2`
    means the challenge; the area only with a verified factor, `aal2` and
    `platform_operator_session()` returning the caller's own id. If the
    database refuses, the page says so and offers sign-out, never "verified".
    With several verified authenticators the challenge tries the next one
    only after a wrong code (`mfa_verification_failed`); any other refusal
    (rate limit, switched-off TOTP, expired challenge, network change, a
    refusal by the MFA verification hook, `mfa_verification_rejected`,
    server error) stops there with its own text, since Core limits these
    calls per address. No submit with fewer than six digits reaches a route,
    and none is sent once sign-out has begun; a verification that answers
    after sign-out began, or after its panel went, does nothing more. A
    re-read never discards an enrolment the operator has open or a message
    on the screen.

11. **The last factor (ruling Q5).** "Remove" appears only while two or more
    verified TOTP factors exist, behind a confirmation; removal is followed at
    once by a session refresh and a fresh read, also when the refresh fails
    or throws. From the confirmation until a read started after the removal
    is on the screen, no Remove control is offered or confirmed, whatever
    other read resolves in between, so a second removal can never be
    confirmed from a stale list; a removal that did not happen says so. The
    product never removes the last verified factor; the release owner does,
    by the runbook. Core holds that floor itself (amended by N6 pull request
    1, fix round 1 and addendum 1): every change to an operator's factors
    (decision 9) runs while Core holds the operator account's lease
    (`take_link_issuance_lease`: one per login address, two minutes, let go
    at once after), so enrolment with its clean-up, verification, removal
    and Cancel run one at a time. A verified factor is removed only after a
    read made under the lease, immediately before the removal, still finds
    another verified factor; a clean-up removes only a factor that such a
    read still finds pending. A second change at the same moment finds the
    lease held and answers `409`, changing nothing. A protected link asked
    for that address while the lease is held is not sent, as when two link
    requests overlap.

12. **Who may enrol (ruling Q7).** The product offers enrolment and the
    challenge only inside `/operator`, which only listed people reach.
    Supabase Auth's project-wide `/auth/v1/factors` API still lets any
    signed-in person enrol a factor directly; doing so admits them neither to
    `/operator` nor to `platform_operator_session()`
    (`tests/unit/acceptance/issue-2675/operator-mfa.localstack.test.ts`, T5
    row 5).

13. **With `CORE_SERVE_UNDER_PATHS=1` (ruling Q2; N3 rest, pull request 2; amended in N5 PR 1, AL-2676),**
    the area's rule holds: a stamped request to `/operator` or `/api/operator/*`
    (the front's `/admin/operator` or `/admin/api/operator/*` on an
    organization's name) answers `404`, and an unstamped request on an unlisted
    host answers `403`. On an operations address an operator signs in unstamped
    and calls `/api/operator/*` unstamped through `admitOperatorArea`. The
    domain-onboarding routes independently check `isOperationsAddress`, pass
    `null` tenant scope through `withOperatorOperation`, and verify AAL2
    via `platform_operator_session()`. The MFA and history routes apply
    decisions 9–11 and 14. `admitOperationsSignIn`
    (`operator-area.ts`), which the admin proxy runs after `admitOperatorArea`
    and before the front's admission, passes `GET` and `HEAD` `/login`, `GET`
    and `HEAD` `/auth/callback`, and `POST /api/auth/signout` (through
    `admitApiMutation`, then `signout.ts`'s own origin check), each with every
    `x-asym-*` request header removed. Every other unstamped path there
    answers as on any host: the staff project's explicit list as before, and
    `403 no-store` for the rest, the demo route's `GET` and `POST` among them.
    A signed-in visit to `/login` there answers `307` to `/operator` after
    the session read alone; the sign-in page (`readOperationsSignIn`) shows
    the password form even with `DEMO_ONLY_LOGIN=true` and lands on
    `/operator`; the callback (`isOperationsSignIn`) lands on `/operator`.
    None of them reads `next`, a name, a generation or a membership
    ([0015](0015-organization-from-the-verified-name.md), decision 20). With
    the switch off none of this runs: `OPERATIONS_NAMES` names hosts staff
    use today, and sign-in there keeps its `next`. The assistant runtime's
    operator actions are unchanged by this decision.

14. **The history with no organization (WP2c rest, AL-2675; amended by N5
    PR 1, AL-2676, and N6 PR 1).** In the area's confirmed state only, the page
    reads `/api/operator/history`, which `admitOperatorArea` admits as decision 9
    says. Its handler answers `refused` below `aal2` without reading, and
    otherwise reads `public.platform_eve_history` through
    `readPlatformHistory` on the request's own session. Domain onboarding
    actions under `/api/operator/domains/*` share the `OPERATOR_API_ROOT`
    admission, operations-address check, mutation admission, stripped
    `x-asym-*` headers and `no-store`/`no-referrer` headers. Their
    `withOperatorOperation` handlers require AAL2 and run without tenant
    scope. A refusal (`42501`) on history shows as refused and any other
    failure as failed, never as an empty history, and a row that carries an
    organization fails the whole read.

15. **An operator with no membership lands on the area (AL-2671 FR-75 (b)).**
    With `CORE_SERVE_UNDER_PATHS` off, sign-in on an operations address leads
    to Mission Control's `/`, whose membership decision refuses a person with
    no row. Until this decision it sent a listed operator to `/no-access`,
    which named neither the area nor a way to it. The admin proxy now passes
    `operatorRedirectTo: "/operator"`, and `createAuthMiddleware` uses it in
    place of `unauthorizedRedirectTo` only when all of these hold: the
    membership decision refused the page, the provider returned a user (the
    test bypass is not one), the person holds no active row of any class, the
    request is on an operations address by decision 1's rule, and
    `caller_is_platform_operator()` answers strictly `true`. An error, a
    non-boolean or a thrown read keeps `/no-access`, so the answer still tells
    a refused person nothing about the list. It is a redirect and admits
    nobody: `/operator` runs decisions 4, 8 and 10 as before, second factor
    included. An operator who also holds a membership keeps Mission Control's
    own answer.

## Proofs

`tests/unit/auth/operator-area.test.ts` (paths, addresses, the variable),
`tests/unit/packages/env/operations-names-schema.test.ts` (the schema),
`tests/unit/apps/admin/operations-sign-in-proxy.test.ts`,
`tests/unit/apps/admin/operations-login-page.test.tsx`, the operations
address cases of `tests/unit/auth/callback-verified-name.test.ts` and
`tests/e2e/n2-on-operations-sign-in.spec.ts` (decision 13, on, on a
production build),
`tests/unit/apps/admin/operator-landing-proxy.test.ts` (decision 15),
`tests/unit/apps/admin/operator-area-proxy.test.ts` (the proxy's table, switch
off and on), `tests/unit/apps/admin/operator-area-transport-proxy.test.ts`,
`tests/unit/apps/admin/operator-area-normalization-proxy.test.ts` and
`tests/unit/apps/admin/operator-area-mutation-proxy.test.ts` (decision 3's
forms, the sub-role and mutation rules of decision 4),
`tests/unit/auth/operator-area-bounded-work.test.ts` (calls to address
helpers, summed input lengths at those helpers and the decoder, and
suffix probes with and without a following segment marker)
and `tests/unit/auth/operator-area-comparison.test.ts` (the bounded gate
against its predecessor, with a separate reference for the two JSON
POST cases), `tests/unit/apps/admin/operator-gate.test.tsx` (the page),
`tests/unit/auth/operator-mfa.test.ts` and
`tests/unit/apps/admin/operator-area-client.test.tsx` (the state, the copy, the
last factor, the secret's absence),
`tests/unit/auth/operator-api-admission.test.ts`,
`tests/unit/packages/api/operator-mfa-routes.test.ts` and
`tests/unit/apps/admin/operator-screens-routes.test.ts` (decisions 9, 10 and
14 as amended: the routes' admission, the handlers, Core's limit, the
secret and code never logged, the screens on the routes alone),
`tests/unit/acceptance/issue-2675/operator-mfa.localstack.test.ts` (Supabase
Auth on refresh and removal) and `tests/e2e/auth-operator-area.spec.ts` (the
journeys, including the absence of the key, plain and grouped, the
`otpauth` address and a slice of the QR's SVG from every Mission Control
response and request, the server log, the browser's storage and the
database; the journey fails when an `/operator` response or a browser store
cannot be read, and reads again, with the same address, headers and cookies,
only an `/operator` route-data fetch the router aborted, as it does after
sign-in, taking only a `200` answer). After a failed case the journey closes
its pages, so Playwright's `error-context.md` holds no snapshot of a page
that may show the key.

What that re-read proves is limited (#2845 item 4). After sign-in the login
screen calls the router's `replace` and then `refresh` at once
(`packages/ui/components/auth/LoginScreen.tsx`), and the refresh aborts the
`/operator` route-data fetch that `replace` started. Both calls run in the
product's code before the journey regains control, so no wait in the journey
can keep that fetch from being aborted, and its bytes reach neither the page
nor the journey. A `200` re-read shows what the server answers to the same
request, address, headers and cookies, not what the aborted response held.

The journey's server log (`.e2e-logs/auth-mail-admin-server.log`) lies
outside every path a workflow uploads, because `next dev` forwards browser
warnings and errors into it (`tests/unit/playwright-auth-mail-config.test.ts`
pins that).
