# Design: Adopt Tenant-Owned Domains With Paths For The Dashboards

## Status And Authority

This design records the owner's decision of 21 November 2026, the revised domain
and routing plan written for it (revision 4, 21 November 2026, "the routing
plan"), and the ruling of 24 November 2026 under the owner's standing rule D-16
that settled the routing plan's twelve decisions. The ruling is final and commits
no money. Where it differs from the routing plan's recommendation, the ruling is
what this change says.

**Amended 2 December 2026 (issue #2877, item 61):** the owner decided that
sign-in, callbacks and session cookies happen only on names Core controls, not
on organization-owned names. Because host-only session cookies issued on Core's
names cannot accompany requests to an organization-owned name, signed-in
surfaces stay on Core's own names and organization-owned names carry public
websites only. See
`## Amendment (2026-12-02 Owner Decision: Sign-In Only On Core-Controlled Names)`
below for the full rule and the earlier sections it supersedes; earlier sections
remain as dated history for provenance.

Nothing here is implemented. The
[implementation record](../../../docs/audits/core-crm-cms-database-implementation-record.md)
is the only place that says what is implemented, integrated or verified.

`ministry.org` stands for an organization's own domain throughout.

## The Target

1. An organization proves it controls `ministry.org` with a DNS record Core asks
   for. Until a name is ready, nothing of the organization is served anywhere.
2. Its home domain serves the website at `/`, the donor account at
   `/donor-dashboard`, Mission Control at `/admin` and the missionary workspace
   at `/missionary`. A staff member with several roles keeps a short segment only
   they see, `/admin/~finance/…`.
3. The domain names the organization. No organization ID appears in any address.
4. Sign-in, registration, password recovery and every mail link happen on the
   organization's own names, sent from its own mail account; there is no Asym
   login, redirect or fallback.
5. A visitor's browser talks only to the organization's names, with one list of
   exceptions: the payment processor on giving pages, a bot challenge on giving
   and sign-in pages if chosen, and map tiles on map pages, with no provider script (ruling 7). Core's
   servers alone reach the database and hosting providers.
6. An organization with several websites names one domain its **home**, where
   accounts and dashboards live.
7. Losing or replacing a domain never leads to an Asym address. A later owner of
   the name inherits nothing Core controls.

Afterwards `admin.`, `donor.` and `missionary.asymmetric.al` serve only Asym's
operations checks and Asym's own demonstration organization, never a tenant.

What does not change: membership as the only authority, the database's check of
the organization on every row, one donor account per organization, a gift's Site
attribution, and money.

## The Twelve Rulings (24 November 2026, under D-16)

| #   | Question                                                 | Ruling                                                                                                                                                                                                                                                                                                                                              | Same as the routing plan's recommendation? | Deciding reason                                                                                                                                                | Unblocks, or check first                                                                                                                                                                                                                                                              |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Where the signed-in areas live                           | **A**, paths on one domain, as the owner chose                                                                                                                                                                                                                                                                                                      | No (the plan recommended B)                | A can be made acceptably safe (controls 1 to 7 below) and built (documented multi-zones; a no-fee merge of apps as fallback)                                   | N0 now. N1's routing proof before any N3 work; controls 1 to 7 live before WP11                                                                                                                                                                                                       |
| 2   | If the routing proof fails: spend, or merge the apps     | No spend; the no-fee steps first (below)                                                                                                                                                                                                                                                                                                            | No (the plan recommended spend)            | A ruler cannot commit money, and the per-request fee has no cap                                                                                                | Only if N1 fails                                                                                                                                                                                                                                                                      |
| 3   | The "Powered by Asymmetric.al" footer credit             | Off by default; an organization may switch it on                                                                                                                                                                                                                                                                                                    | Yes                                        | "The entire experience belongs to the tenant"                                                                                                                  | N2 page identity; reversal is one default there                                                                                                                                                                                                                                       |
| 4   | Where the operators' console lives                       | Only on an Asym operations address, refused on tenant domains                                                                                                                                                                                                                                                                                       | Yes                                        | It is Asym's own tool; no operator session beside tenant content                                                                                               | WP2c part 2                                                                                                                                                                                                                                                                           |
| 5   | Before an organization's domain is ready                 | Nothing tenant-facing until a tenant-owned name is ready; an operator may start the first challenge                                                                                                                                                                                                                                                 | Yes                                        | The owner's decision from the first click                                                                                                                      | WP3a part 1 amendment, N5; the ADR-0196 line in N0                                                                                                                                                                                                                                    |
| 6   | Core for accounts and dashboards only, website elsewhere | Yes, on a name the organization owns                                                                                                                                                                                                                                                                                                                | Yes                                        | Forcing a website move blocks adoption                                                                                                                         | N1 also proves a home with no website at `/`                                                                                                                                                                                                                                          |
| 7   | Provider hosts in a visitor's browser                    | Provider hosts: none from the browser, server-side allowed. Map tiles: a listed browser exception on map pages, with no provider script                                                                                                                                                                                                             | Partly (the plan proxied map tiles)        | Under A the hidden session already forces the first-party data path; tiles are data, not script, and proxying them costs unmeasured money for no security gain | N1 measures added function calls and outbound data; the figure is reported before N6 is built, and work stops if it needs a plan change or add-on. A full-size upload is proved; the 20 MiB beta (4 GB memory) only with the owner's word, else the product's upload limit comes down |
| 8   | Where the dashboards answer                              | The home domain only                                                                                                                                                                                                                                                                                                                                | Yes                                        | Under A each signed-in domain carries the same-origin risk                                                                                                     | WP3a part 1 amendment, WP3b re-scope                                                                                                                                                                                                                                                  |
| 9   | Staff sessions and fresh proof                           | Yes, as recommended: staff sessions end after 12 hours or 60 minutes idle; refunds, role changes, payment-account changes, domain changes and exports need fresh proof (password or second factor) lasting 10 minutes; changing a password, email address or second factor asks for the current one on every surface; Core's own gate enforces this | Yes                                        | Under A, the main containment left for a script acting as staff                                                                                                | N6 gate. Check first: N4 proves Core's current-password check                                                                                                                                                                                                                         |
| 10  | After a lost domain passes to a stranger                 | Reset passwords and notify                                                                                                                                                                                                                                                                                                                          | Yes                                        | The collected password opens every organization the person belongs to                                                                                          | N7. Check first: sign-in records host and generation                                                                                                                                                                                                                                  |
| 11  | Getting back in after losing the home domain             | Yes to all three: operator-started successor, donors through the processor's billing page, a spare name offered but not required                                                                                                                                                                                                                    | Yes                                        | Home-only makes home a single point of failure                                                                                                                 | N7. Check first: the billing page enabled for every payment account, and a cancellation route where it is not                                                                                                                                                                         |
| 12  | A holding page on a real domain during a website's move  | No holding page on a real domain                                                                                                                                                                                                                                                                                                                    | Yes                                        | The old website serves until the new one is proved                                                                                                             | Check first: N5's proof (a pre-generated certificate, the name checked before DNS moves, a way back) before onboarding any live website; pre-generation by the provider's command-line tool until an API is shown                                                                     |

Several rulings hold more than one decision:

- **7** is three: provider hosts (forced by A), map tiles (cost), and staff single
  sign-on, which Phase 44 revisits.
- **9** is two: session lengths, and the list of acts that need fresh proof, which
  WP8 and later money packages extend.
- **11** is three recovery measures.
- **1** also settles option C's question: no third-party website scripts unless
  the owner later chooses C.
- **2** exists only under A; **5** and **12** share the second-name path (an
  organization moving an existing website works on a second name it owns, such
  as `new.ministry.org`, until launch).
- **8** is revisited if N7's drill shows that losing home recovers too slowly.

### Decision 1: what A costs against B

The routing plan offered A (paths on one domain, the owner's form), B (staff and
missionary dashboards on their own tenant-owned names) and C (every signed-in
area on its own name). It recommended B. The owner chose A; the ruling keeps
the owner's choice and records its price, as written:

1. **Security:** under A a script on any page of the domain (a renderer flaw, a
   compromised payment or challenge script) acts as the signed-in staff member,
   and no strict policy stops injected inline script; under B the browser keeps
   the website out of the dashboards.
2. **Effort:** A adds five large, three medium, one small package; B three of
   each (N3 large not small, N6 large not medium).
3. **Operations:** A adds a front, a signed stamp and its key, a hop on every
   dashboard request, per-app rollback to prove, and a proof that can fail into
   decision 2; B needs three names per organization.
4. **People:** A is one name and one sign-in for a staff member who gives; B a
   second sign-in.
5. **Reversal:** B later discards N3 and the stamp; choosing before N3 starts
   costs nothing.

### Decision 2: before any spend

If N1's routing proof fails:

1. Find which check failed; fix it within the front at no fee (the stamp by a
   rewrite-set secret header, as Vercel documents, or a signature); re-run.
2. If it still fails, read the managed-routing price page. Only if two projects
   carry no fee at all, per-request included, move the missionary app into the
   donor app and route two projects.
3. Otherwise stop and bring the owner: "The routing proof failed because \_\_\_.
   Managed routing costs $250 a month for the third project plus $2 per million
   routed requests, uncapped: about $\_\_\_ a month at N1's measured volume. Approve
   with a monthly ceiling of $\_\_\_, or merge the apps (no fee; releases coupled;
   the largest job)?"

## How It Works Under A

- **One front.** The home domain is attached to the donor app (the front). It
  passes `/admin/…` to the staff app and `/missionary/…` to the missionary app.
  Those two get a base path, a fixed prefix in front of all their addresses.
  Crossing apps reloads the page. Reserved paths: no CMS page may take a
  dashboard, sign-in or system path.
- **The stamp.** Behind the front each dashboard app would see its own project
  address, from which today's code builds addresses and checks origins. So the
  front stamps each request with the verified address, signed so that only the
  front can make it, and the two apps refuse anything unstamped.
- **Six recorded proofs for each name:** control (Core's own single-use DNS TXT
  challenge, which starts a new generation of the name), attachment (an operator
  with a second factor), routing (the provider's authenticated answer, then the
  pointing record seen resolving), HTTPS (a certificate answering on the real
  name for this binding and generation), sign-in ready, and activation by the
  organization's administrator. Ready names admit staff; visitors see nothing
  until activation.
- **Sign-in and mail links are first-party.** Credentials go to Core's own route;
  Core's server talks to the auth provider and sets the session. Registration,
  recovery, invitation and change-of-email links are protected-action links that
  do nothing until a person presses the button, land on the organization's
  verified name for that surface (under A, the home domain), are refused on any
  other organization's domain or a later generation, and work in any browser.
  Mail comes from the organization's own mail account (ADR-0029), so no automated
  mail goes out before it is connected; the first administrator gets an
  operator-issued, single-use link handed over in person.
- **One domain shares one session, so paths are not security boundaries.**
  Controls 1 to 7 apply: (1) the session cookie unreadable by page scripts,
  secure-only and locked to its exact name; (2) a content security policy on
  every page, which must allow inline script because a strict one is
  incompatible with prerendering; (3) third-party scripts only on giving pages;
  (4) the four content gaps closed (the rich-text cleaner, a mail-image upload's
  extension, receipts' no-sniffing header, service workers refused); (5) write
  checks compare the exact address; (6) dashboards refuse to be framed and keep
  nothing sensitive in browser storage; (7) fresh proof and shorter staff
  sessions (ruling 9).
- **Replacing and losing a domain.** The new domain passes all six proofs first;
  one step moves home and the old domain refuses every signed-in page. A name is
  never detached while its DNS still points to the platform; it stays fenced. On
  evidence that a stranger controls a lost name, Core fences that generation,
  ends its sessions, and has those who signed in there reset their password,
  told why (ruling 10).

The routing plan's sections 3 to 9 and its appendix E hold the detail each
package inherits (file references, the stamp's two key arrangements, the cookie
writers, the link sources to replace). They are copied into each package's brief,
not into the repository.

## The Order Of Work

**Stops:** WP3b's parts that assume a separate portal host; WP3a part 2 as
drafted; further work on the organization ID in addresses.

**Goes on:** WP2c part 1, the release-job change and the record; WP4a (its write
check later reads the stamped address); WP3a part 1's migrations that part
cleanly from the domain model (being checked); WP3c's invitation table and issuer,
whose links take the protected-action form; WP5; WP6, except its edits to files
N2 moves.

**Amended before merging:** WP3a part 1's domain model (medium): each claimed
name records its generation, the surfaces it may serve, the hosting project that
should answer, and whether it is ready or active; a Site exists before its
domain; a row is written only when a challenge passes; the donor-portal record
keeps its ID and now means home. WP3b, re-scoped (medium): the redirect goes to
home, carries only listed query values, and sign-in paths are refused on Sites
that are not home. WP2c part 2's operator area (small): on the Asym operations
address only.

**New packages**

| #   | Package                                                                       | Size   | Waits for                                                                                |
| --- | ----------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| N0  | This change: the OpenSpec change and the edited documents                     | Medium | Nothing                                                                                  |
| N1  | First proofs on tenant names: routing, sign-in, data, uploads, media, caches  | Medium | N0                                                                                       |
| N2  | Organization from the domain; page identity; Web Studio cookie                | Large  | N1, and the WP3a part 1 amendment                                                        |
| N3  | Serving under paths: base paths, rewrites, the stamp, renames, reserved paths | Large  | N1's routing proof (ruling 1)                                                            |
| N4  | First-party sign-in and protected mail links                                  | Large  | N1                                                                                       |
| N5  | Onboarding: challenge, proofs, activation, monitoring                         | Large  | N1, the WP3a part 1 amendment                                                            |
| N6  | Hardening: cookie, policy, headers, content gaps, data path, staff sessions   | Large  | N1's cost figure (ruling 7); its headers start beside N1; the cookie work after N2 to N5 |
| N7  | Replacement and loss: fencing, ending sessions, recovery                      | Medium | N6                                                                                       |
| N8  | Release checks through a test tenant domain                                   | Small  | N5 part 2 (amended 2026-12-02, item 61)                                                  |

**Sequence.** N0 first, then N1. Beside N1: the WP3a part 1 amendment, WP3b's
re-scope and N6's headers. Then N2, N3, N4 and N5; then N6's cookie work; then
N7. N8 waits for N5 part 2 (amended 2026-12-02, item 61). Controls 1 to 7 are live before WP11.

**Effect on the program.** WP7 waits for the reserved paths. WP8's signed-in
giving runs on home. WP9 runs on a test tenant domain. WP11, the first real
organization, waits for N4 to N7. This adds five large, three medium and one
small package. No source gives a duration.

## Not Verified, And What Settles Each

| Item                                                                                                                                                                                                                                                                                                                | Settled by                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Behind the front: the host each dashboard app sees; that the signed stamp arrives; form actions, Web Studio and the assistant under a base path; session-setting responses never cached by the provider's network; redirect addresses; the role suffix under a base path                                            | N1 on a test deployment                                                                        |
| The stamp's verifying key: a rewrite-set secret header, as Vercel documents, or a signature; whether a header set by the front's routing reaches the two apps                                                                                                                                                       | N1                                                                                             |
| Added function calls and outbound data from the first-party data path (ruling 7)                                                                                                                                                                                                                                    | N1 measures; the figure is reported before N6 is built                                         |
| A full-size upload (5 MiB plus overhead) through a tenant name, and signed, transformed and ranged reads there; the 20 MiB body opt-in is a public beta needing the 4 GB memory setting                                                                                                                             | N1, before N6 is sized; the beta only with the owner's word, else the product limit comes down |
| Caches keyed by Site, name and generation through every cache, the provider's network included; a response that sets or refreshes a session never cached                                                                                                                                                            | N1 and N2                                                                                      |
| A home with no website at `/` (ruling 6)                                                                                                                                                                                                                                                                            | N1                                                                                             |
| The rebuilt isolation check: two tabs under two staff roles; a read and a write from a stale tab both refused                                                                                                                                                                                                       | N2                                                                                             |
| The provider's one-time token for each kind of link, and that the provider sends no mail of its own on these flows or from its public sign-up and recovery endpoints                                                                                                                                                | N4                                                                                             |
| Whether a per-domain allowlist is still needed, its size limit, and a fallback setting that resolves nowhere                                                                                                                                                                                                        | N4, on a disposable project                                                                    |
| The forwarded-address setting for rate limits working for Core's server-side calls                                                                                                                                                                                                                                  | N4                                                                                             |
| Core's own check of the current password on every surface (ruling 9)                                                                                                                                                                                                                                                | N4, before N6's gate                                                                           |
| The landing page's one inline script pinned by a per-request random value on one route                                                                                                                                                                                                                              | N4                                                                                             |
| A certificate pre-generated and the real name checked before DNS moves, then a cutover with a way back; whether pre-generation can be driven by API (the provider documents its dashboard and command-line tool only)                                                                                               | N5, before onboarding any live website (ruling 12)                                             |
| Registration-expiry data for each top-level domain                                                                                                                                                                                                                                                                  | N5                                                                                             |
| The first-administrator link for a person who already administers another organization                                                                                                                                                                                                                              | N5                                                                                             |
| Locking the session cookie to its exact name with the auth library's split cookies; which further auth-client call sites write cookies                                                                                                                                                                              | N6                                                                                             |
| Staff single sign-on behind a first-party route (ruling 7)                                                                                                                                                                                                                                                          | A proof before Phase 44 is planned in detail                                                   |
| Shortening the one-hour access-token window                                                                                                                                                                                                                                                                         | N7                                                                                             |
| Sign-in recording host and generation (ruling 10)                                                                                                                                                                                                                                                                   | N7, checked first                                                                              |
| The provider's authenticated answer that a removed name is absent, before a claim is released                                                                                                                                                                                                                       | N7                                                                                             |
| The processor's billing page enabled for every organization's account, and a cancellation route where it is not (ruling 11); a donor really stopping a monthly gift while home is unavailable                                                                                                                       | N7, checked first                                                                              |
| Whether a provider-side claim of a detached but still-pointed name is possible on today's DNS targets                                                                                                                                                                                                               | One disposable add, remove and re-add test                                                     |
| Managed routing's host behaviour and current prices (only if N1 fails)                                                                                                                                                                                                                                              | Ruling 2's steps                                                                               |
| The organization's mail-account price                                                                                                                                                                                                                                                                               | Read at onboarding design                                                                      |
| Hosted plan, credentials and Auth settings                                                                                                                                                                                                                                                                          | The WP1 census                                                                                 |
| WP3a part 1's independent migrations parting cleanly from the domain model                                                                                                                                                                                                                                          | The coordinator's check                                                                        |
| Which address serves a closed organization's export download (the plan's "Offboard a tenant (WP10)" row). Under rulings 4 and 8 the only consistent address is the closed organization's own home domain, and the plan does not yet say that name stays admitted after closure. An open question, not answered here | The package that owns closing an organization (WP10's offboarding)                             |
| Realtime stays off unless a tenant-hosted connection is proved                                                                                                                                                                                                                                                      | Before any live update is switched on                                                          |

A fact, not a doubt: the database provider allows a single custom domain per
project, so it is no route to a domain per tenant.

## Data Ownership, Security, Compatibility And Rollback

- **Ownership.** The claimed-name record (name, generation, organization,
  surfaces it may serve, expected hosting project, ready or active) is Core's,
  in the WP3 tables. The donor-portal host record keeps its ID, because gift
  intake records it; it now means the organization's home.
- **Security.** Membership and the database's row rules remain the only
  authority; the domain only selects the organization, and a path only routes.
  Controls 1 to 7 and ruling 9 contain the one-domain risk; they are live before
  the first real organization (WP11).
- **Compatibility.** WP2b's organization ID in the address is already merged; N2
  removes it and keeps `~<sub-role>`. No migration is in this change.
- **Rollback.** This change is documentation; reverting its commits restores the
  earlier text. Each package states its own rollback.

## Amendments (2026-11-30 Founder Rulings)

The following accepted ADRs reconcile downstream product surfaces with Rulings 1–12 above without weakening tenant-owned domain isolation:

- **Remote MCP & Platform API (`ADR-0240`, amended 2026-11-30):** Hosted 100% on each tenant's home domain (`https://ministry.org/api/mcp`, `https://ministry.org/api/v1`, `https://ministry.org/.well-known/oauth-protected-resource`) — zero `asymmetric.al` or `asymmetrical.org` tenant hostnames. Granting, widening, or rotating Tier-3 autonomous agent tokens requires Ruling 9 fresh human proof; payment-account changes, domain changes, role/permission/agent-autonomy changes, and bulk PII exports remain permanently human-fresh-proof-only.
- **Product Eve (`ADR-0241`):** Strictly an internal Asym platform-operator engineering bot on Asym's internal operations host (Ruling 4 + `ADR-0228` `authz.platform_operators`); removed from tenant Mission Control and tenant domains.
- **Declarative Web Studio & Unified Tenant Brand Theming (`ADR-0243`):** Web Studio stays 100% declarative and visual under Ruling 1 (no ministry-authored custom TSX compiled into Core's runtime, no isolated third-party Puck origin); custom-coded websites use Ruling 6 + API/MCP. Bounded, data-only, WCAG-AA-enforced Tenant Brand Versions theme both Donor Dashboard and Missionary Workspace via zero-FOUC SSR CSS variables with zero custom CSS and zero third-party font hosts (Ruling 7).
- **Managed Verified-Domain Email & Native Mobile Field Offline (`ADR-0244`):** Adds an Asym-managed sending option on each tenant's own verified `ministry.org` domain alongside BYO-Resend (zero `asymmetric.al` sender). Preserves Ruling 1 Control #4 (**zero service workers on `ministry.org`**) by delivering true offline field capabilities in Phase 39 via a thin native mobile app (Expo / React Native).
- **Commercial Production Readiness (`ADR-0245`, Phase 45):** Assigns explicit ownership for closing the open closed-tenant export download URL question (above, row `Offboard a tenant (WP10)`), automated domain detachment/fencing on offboarding, SaaS billing/non-payment safety, and per-tenant logical recovery + API/MCP/webhook rate-limiting & SSRF guards.

## Amendment (2026-12-02 Owner Decision: Sign-In Only On Core-Controlled Names)

**Decision and public record.** On 2 December 2026 the owner decided item 61 of
issue #2877
(https://github.com/Asymmetric-al/core/issues/2877#issuecomment-7348110177):
"sign-in always happens on our own domain; the organization's domain shows the
public website and hands off to ours. Nothing new to build." A name an
organization owns carries the public website; to sign in, the visitor is handed
off to Core's own name, and any return link goes only to a public page on one of
the organization's own active names (checked against them so the hand-off cannot
be used as an open redirect). Signed-in donor surfaces and signed-in or
repeat-gift checkout stay on Core's own name; guest giving on the public website
is unchanged. No sign-in form, no callback, no session cookie of any kind, no
session-cookie-setting route and no session-cookie-refresh is ever served on a
name Core does not control. The second option of item 61 (a
session of Core's own bound to the organization's name) is not built. Gate 17
becomes a standing rule rather than a gate awaiting an answer.

**Reason.** On a name an organization owns, the cookie is the auth provider's
session for the whole project; if HTTPS service of that name passes back to the
domain's owner, a returning browser would hand that cookie to the new server.

**Consequence for signed-in surfaces and present code state.** Because Core's
session cookie is host-only (`__Host-`), a cookie issued on Core's own name
never accompanies a request to an organization-owned name, and onboarding
refuses names under Core's own domains so an organization's verified home name
is always organization-owned. No signed-in surface (donor account, Mission
Control, missionary workspace or Web Studio) therefore lives on an
organization-owned name; signed-in work stays on Core's own names, so serving
under paths has no signed-in use.

Present code fact: with `CORE_SERVE_UNDER_PATHS` unset, once an
organization-owned name reaches `state = 'active'`, `refuseInactiveCustomHost`
(`packages/auth/verified-name.ts:385`) lets it fall through to ordinary auth
(`apps/donor/proxy.ts:41,58,94-99`): `/login` renders, `/auth/callback`
exchanges a code (`packages/api/src/auth/callback.ts:111`), `/api/auth/sign-in`
sets session cookies (`packages/api/src/auth/sign-in.ts:100`), `/donor-dashboard`
answers for an authorized donor, and public-page middleware can refresh session
cookies (`packages/auth/middleware.ts:488-503,538`). No organization-owned name
is active in production (the implementation record counted zero active
production tenant names on 2 December 2026,
`docs/audits/core-crm-cms-database-implementation-record.md`, Gate 17). Before
any organization-owned name is activated, N5 part 2 must put tested refusals in
place for all five classes on every organization-owned host (see `tasks.md`
task 7.3).

**Protections by origin (controls 1 to 7).** Every control that protects a page
a visitor reads without signing in holds wherever that page is served — on an
organization-owned name and on Core's own names — because published CMS content
still renders on the organization's name
(`apps/donor/app/(public)/(solid)/[...cmsSlug]/page.tsx:58`). Only session
controls belong to Core's names alone:

1. **Session cookie (`__Host-`, `HttpOnly`, `Secure`):** Core's own names only;
   no session cookie of any kind is set or refreshed on an organization-owned
   name.
2. **Content security policy and security headers:** both organization-owned
   names and Core's own names, on every page.
3. **Third-party scripts only on giving pages** (and ruling 7's map-tile browser
   exception with no provider script on map pages, plus the first-party data
   path): both organization-owned names and Core's own names, wherever those
   pages are served.
4. **The four content gaps** (the rich-text cleaner, a mail-image upload's
   extension, receipts' no-sniffing header, and service workers refused): both
   organization-owned names and Core's own names, wherever published content,
   uploads, receipts or pages are served.
5. **Exact-address write checks by a signed-in person:** Core's own names only
   (public website forms and guest giving retain their own origin and bot
   checks).
6. **Framing and browser storage:** framing restrictions hold wherever they
   apply on both organization-owned names and Core's own names; dashboard
   anti-framing and keeping nothing sensitive in browser storage apply on Core's
   own names.
7. **Staff session limits and fresh proof (ruling 9: 12 hours, 60 minutes idle,
   10-minute fresh proof):** Core's own names only (no staff session exists on
   an organization-owned name).

**Activation evidence coupling (N5 part 2).** The sign-in onboarding probe,
activation command and table constraints are live and coupled today: activation
runs the admin probe (`packages/api/src/domains/onboarding-service.ts:565,609`),
`activate_site_domain` refuses without `sign_in_ready` evidence
(`supabase/migrations/20261201040100_n5_1_domain_onboarding_commands.sql:1006-1018`),
and `public.site_domains` forbids activation before `sign_in_ready_at`
(`supabase/migrations/20261125010000_wp3a1b_claimed_names.sql:91-92`); home
designation (`packages/api/src/domains/admin-routes.ts:503`), `reviewUrl`
(`packages/api/src/domains/contract.ts:304`) and the onboarding checklist
(`apps/admin/app/(app)/settings/sites/domain-onboarding-section.tsx:123`) also
run with paths off. Dropping the fifth proof alone would strand a claimed domain
between HTTPS and activation and break a release website check after its
database step. Defining what proves an organization-owned website ready without
sign-in and changing the probe, the activation command and the table constraints
must therefore land together in one N5 part 2 pull request (`tasks.md` task
7.4); until that pull request merges, all three stay as they are.

**Signed-in checkout on Core's name (N5 part 2).** Without a `site_domains` row,
`apps/donor/app/(public)/(solid)/checkout/page.tsx:47-61,100-107` currently
classifies a Core host as a website (`isHome: false`) and skips
`signedInEmail()`. In N5 part 2, signed-in and repeat-gift checkout hand off to
Core's donor `/checkout` route carrying the listed checkout query parameters
(designation `fund_id` or `missionary_id`, `amount`, `frequency`, `coverFees`,
`sourceSiteId` for entry-Site attribution, and any validated public return URL).
On Core's donor host, checkout recognizes the Core donor-account host directly
and reads the signed-in donor session. The organization of the gift is the
designation's (a fund or a worker belongs to exactly one organization; read on
the server), and the request acts only under a live donor membership of the
signed-in person in that organization, selected on the server (the carried
selection of `ADR-0227`). `sourceSiteId` is validated against that organization
and is attribution only; neither it nor a referrer ever selects the organization
or the person (`ADR-0214`). Two cases are defined and tested before this path is
built: a person with donor memberships in several organizations (not refused:
the designation decides), and a signed-in person with no donor membership in the
designation's organization (ruled in the brief of N5 part 2; refused until it
is). On an organization's own donor account address the designation must belong
to that organization (amended 28 December 2026, last section). Guest giving on
the organization's public website is unchanged.

**What this supersedes in this file, by section.** Earlier sections remain in
this file as dated 21/24 November 2026 provenance; wherever they conflict with
this decision, this section governs:

- **Status And Authority:** supplemented by this 2 December 2026 owner decision.
- **The Target:** items 2, 4, 5 (for sign-in and dashboards), 6, 7 (as to Asym
  addresses for signed-in surfaces) and the paragraph limiting `admin.`,
  `donor.` and `missionary.asymmetric.al` to operations checks and demonstration
  are superseded. For browser sessions, organization-owned names serve public
  pages and hand sign-in off to Core. The 23 December clarification below
  covers the API and Remote MCP. Item 1
  (DNS verification before serving a public website), item 3 (for public website
  host resolution) and the unchanged membership, row-check, donor-account,
  Site-attribution and money invariants still hold.
- **The Twelve Rulings (24 November 2026, under D-16)**, **Decision 1: what A
  costs against B** and **Decision 2: before any spend:**
  - _Superseded:_ ruling 1 (paths on one tenant-owned domain for signed-in
    areas), ruling 2 (managed-routing or app-merge fallback for A), ruling 6 (a
    tenant-owned home serving accounts and dashboards while the website lives
    elsewhere), ruling 8 (dashboards answering on a tenant home domain only),
    ruling 10 (resetting passwords after losing a tenant domain, because
    tenant-owned names serve no sign-in or session cookie) and ruling 11
    (home-domain loss account lockout recovery, because donor, staff and
    missionary accounts stay on Core's own names).
  - _Retained as scoped to this decision:_ ruling 3 (footer credit off by
    default on tenant websites), ruling 4 (operator console on Core's operations
    address only, refused on tenant domains), ruling 5 (nothing of a tenant's
    public website is served until verified; an operator may start the first
    challenge), ruling 7 (no provider hosts from the browser; first-party data
    path and map-tile exception on both organization-owned and Core names),
    ruling 9 (staff session limits of 12 hours and 60 minutes idle plus
    10-minute fresh proof, built and enforced on Core's own names with no staff
    session on an organization-owned name) and ruling 12 (no holding page on a
    real domain during a website's move).
- **How It Works Under A:** superseded for one-front dashboard path rewrites
  (`/admin`, `/missionary`), the signed front stamp, proof 5 (`sign-in ready`
  once replaced atomically in N5 part 2 task 7.4), staff admission on ready
  tenant names, first-party sign-in and protected mail links on tenant home
  domains, same-domain website-and-dashboard session sharing, and ending
  sessions or resetting passwords on lost tenant domains. Public-page
  protections (controls 2, 3, 4 and applicable framing) still apply on both
  organization-owned names and Core's own names.
- **The Order Of Work** and **Not Verified, And What Settles Each:** superseded
  for WP3b home redirects to a tenant home domain (`design.md:187-189`), WP8
  signed-in giving on a tenant home domain (`design.md:210-211`), the
  closed-tenant export download assumption on a tenant home domain
  (`design.md:245`, `ADR-0245`), and unverified items tied to tenant-domain
  dashboard routing, front stamps, tenant-domain sign-in or doorway links, or
  home-domain session loss. Remaining packages N5 part 2, N6 parts 2 and 3, N7
  and N8 follow `tasks.md` sections 7 to 10; N8 waits for N5 part 2.
- **Data Ownership, Security, Compatibility And Rollback:** `public.site_domains`
  carries verified public `website` bindings for organization-owned names; the
  coupled `sign_in_ready_at` / probe / constraint model changes only atomically
  in N5 part 2 (task 7.4); controls 1 to 7 split between public-page protections
  (every origin) and session controls (Core's own names) as listed above.
- **Amendments (2026-11-30 Founder Rulings):** under item 61, every browser
  sign-in or consent screen (including OAuth 2.1 browser sign-in/consent and Web
  Studio) lives on a name Core controls. Item 61 left the address of token-authenticated
  endpoints open. On 23 December 2026 the owner confirmed `ADR-0240` in
  [#2898](https://github.com/Asymmetric-al/core/issues/2898#issuecomment-7978759757). The Platform API, Remote MCP and protected-resource discovery use
  the organization's verified, active home domain. The token must identify that
  same organization. These endpoints neither read nor set a session cookie.

**Other accepted places affected by the decision of 2 December 2026.**
Entries below identify the clauses it superseded and the references since
reconciled with it.

- `openspec/specs/platform-surfaces/spec.md:34` binding
  `openspec/contracts/platform-surfaces.md#contract-97b0df0346d1e05b1082` —
  reconciled with the 2 December 2026 amendment of ADR-0185. The portal and
  sign-in use names Core controls.
- `openspec/specs/platform-surfaces/spec.md:50` binding
  `openspec/contracts/platform-surfaces.md#contract-6819f41eda9db4396a58` —
  superseded on 2 December 2026 as to serving the signed-in missionary
  workspace on an organization-owned name (`my.ministry.org`).
- `openspec/changes/add-multi-site-management/specs/platform-surfaces/spec.md:9`
  now binds `openspec/contracts/platform-surfaces.md#contract-18b642a8149baf20e7ca`
  (amended 2026-12-02, ADR-0185). Earlier home-domain clauses here and in
  prior versions of the Donor Portal contract are historical.
- `openspec/changes/build-crm-cms-database-foundation/specs/identity-and-access/spec.md:9`
  now binds `openspec/contracts/identity-and-access.md#contract-fff227477a6c468c23d4`.
  Earlier versions, and clauses of its `design.md` and `tasks.md` that place
  sign-in, session cookies or signed-in dashboards on tenant-owned names, were
  superseded on 2 December 2026.
- `openspec/changes/sitestacker-parity/specs/outbound-communications/spec.md:248`
  binding
  `openspec/contracts/outbound-communications.md#contract-3abb5e592f4ced098948`
  — reconciled with the 2 December 2026 amendment of ADR-0185. Earlier
  versions that put sign-in links on Tenant-owned names are historical.
- `openspec/changes/add-statement-studio/specs/document-production/spec.md:544`
  binding
  `openspec/contracts/document-production.md#contract-efdd8befd00d95272426` (and
  its `design.md`) — superseded on 2 December 2026 as to serving authenticated
  document-access links on tenant-owned names.
- `openspec/changes/add-multi-site-management/specs/multi-site-management/spec.md`
  now binds `openspec/contracts/multi-site-management.md#contract-0826f83c88d237e396b1`.
  The earlier version (`e86a996f2239e74c8a4b`) kept the Donor Portal unavailable
  until a tenant home domain was active. It is historical.
- `openspec/changes/add-donor-dashboard-depth/` — superseded on 2 December 2026
  wherever a scenario names a tenant-owned home domain for donor dashboard
  access.
- `docs/audits/core-crm-cms-database-target-architecture.md` (sections 5, 6.6,
  8, 9, WP2, WP3, WP7, WP8, WP12, 13, 15) — superseded on 2 December 2026
  wherever it places sign-in, callbacks, session cookies or signed-in surfaces
  on tenant-owned names.
- Decision records touched by N0 (`ADR-0025`, `ADR-0037`, `ADR-0174`,
  `ADR-0185`, `ADR-0193` to `ADR-0199`, `ADR-0224`, `ADR-0227`, `ADR-0236`) and
  the Phase 2, 4, 5, 12, 17, 24, 25 and 26 requirement documents,
  enterprise-identity specification, and environment, release and architecture
  guides touched by N0 — superseded on 2 December 2026 in this same point.
- `ADR-0214`, `ADR-0242`, `ADR-0243` and `ADR-0245` (added 22 December 2026) — superseded
  on 2 December 2026 wherever they place sign-in, sign-up or a dashboard on a
  tenant-owned name.

Reconciled at the clause on 22 December 2026 and updated on 27 December 2026: `ADR-0185`, `ADR-0193`, `ADR-0195`,
those four records, the Phase 1, 4, 5, 17, 24 and 25 requirement documents,
`add-donor-dashboard-depth`, `add-multi-site-management`, which now binds
`openspec/contracts/multi-site-management.md#contract-0826f83c88d237e396b1` and
`openspec/contracts/platform-surfaces.md#contract-18b642a8149baf20e7ca`, and the
Phase 4 clause of `sitestacker-parity`, which now binds
`openspec/contracts/platform-product-intent.md#contract-e3b426793a51aedc59fd`. The Donor Portal requirement of
`openspec/specs/platform-surfaces/spec.md` and the protected-action requirement
of `sitestacker-parity` have since been reconciled with the ids named above.

**Built machinery behind `CORE_SERVE_UNDER_PATHS` and open points.** No
signed-in surface is served on an organization's own name, so serving under
paths has no signed-in use. Decided by item 61: a mailed link that ends in a
session (registration, recovery, invitation or change of email) is sign-in, so
its place is a name Core controls, issued and redeemed there before any
organization-owned name is activated (`tasks.md` task 7.3 (d)). Left open, and
the owner's: (1) whether the serving-under-paths routing built for signed-in
pages on an organization's name is removed (asked 3 December 2026); and (2) whether
an organization without a verified domain may use a Core address for the
Platform API and Remote MCP (no fallback approved in #2898). How a person with
donor memberships in several organizations reaches each organization's donor
account was the third open point; the next section decides it.

## Amendment (2026-12-28 Owner Decision: One Donor Account Address Per Organization)

Donor accounts of different organizations are fully separate for the donor. This
section governs wherever an earlier one leaves the point open.

1. **The address.** Each organization's donor account is served at
   `<label>.<zone>` on a name Core controls, for example
   `give-hope-demo.donor.asymmetric.al`. The zone is set for each environment
   (`DONOR_ACCOUNT_ZONE`). The label is copied once from the organization's slug
   and does not follow a later change of the slug. It is not a Site name, has no
   `site_domains` row and serves no Site.
2. **What it decides.** The address selects the organization and authorizes
   nothing. A live donor membership there admits the person, read again on the
   server for every request.
3. **No choice between organizations.** No page, message or answer on one
   organization's address depends on whether the person gives to another. There
   is no organization chooser, list or switch in the donor account.
4. **An unknown address** answers like any page that does not exist and never
   falls back to the shared address.
5. **The shared address** (the zone's own name) sends signed-in portal
   visits to the organization's address when the person has an active or
   suspended donor account at exactly one organization. The path and query
   go along, except that `/no-access` leads to `/` and a `next` pointing to
   `/no-access` drops out. A page load ends the shared sign-in before the
   person signs in at the organization. A person with an active staff or
   missionary role on a host shared under paths keeps that sign-in and can
   still switch accounts at `/no-access`. HEAD and navigation data requests
   leave the sign-in alone. Prefetches and transport paths stay put.
   People with several donor accounts or none see the same invitation to
   open their account from the organization's website or an email it sent.
   Protected links, APIs and hand-offs stay where they were opened. The
   website hand-off sends the person to the organization's address.
6. **Checkout.** On an organization's address the designation must belong to that
   organization. A designation of another organization and an unknown one get the
   same answer: `400 target_not_found` when a gift is started,
   `503 giving_unavailable` from the checkout settings,
   `403 monthly_account_required` for a monthly gift and
   `404 restart_unavailable` for a restart. On the shared address the designation
   still decides, as in item (b) of `tasks.md` task 7.3.
7. **When the address cannot be read.** A hand-off from a website, or a request
   at an organization's address, answers `503` and offers no shared page instead.
   The hand-off page has a link that tries again.
8. **An address stays with its organization.** Taking the migration back keeps
   the labels. An address that has led to one organization never leads to
   another while the first one exists.

With the zone unset, every address in use answers as before this amendment. A
name two or more labels below a Core name, which no environment served before,
answers `503` in the donor app unless the environment's own settings name it.

This amendment settles the address only. The owner decided on the same day that
each organization's donor account also has its own login; the amendment of
28 December 2026 to `ADR-0214` records that.
