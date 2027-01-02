# Tasks: Adopt Tenant-Owned Domains With Paths For The Dashboards

Status is not kept here. The
[implementation record](../../../docs/audits/core-crm-cms-database-implementation-record.md#5-work-packages)
is the one place that says whether a package is ready, active, implemented,
integrated, verified or blocked. A checkbox is ticked only after the coordinator
has recorded the package as verified there, with its evidence.

Every package below works test first (red, green, refactor) at the nearest
stable seam, runs its focused tests and the applicable repository gates, proves
the items `design.md` lists for it under "Not verified" before it builds on
them, and states its rollback. A failed proof with no named fallback stops the
package and returns to the owner.

## 1. N0: record the decision (this change)

- [x] 1.1 Proposal, design and spec deltas of this change; the new contract
      sections, with the bound active changes re-pointed.
- [x] 1.2 The plan, the implementation record, the decision records, the
      requirement documents and the guides edited at the clause.
- [x] 1.3 `bun run openspec:validate`, `bun run verify:openspec-deltas`,
      `bunx vitest run tests/unit/docs` and `bun run format:check` pass.

## 2. Amendments to packages in flight

- [x] 2.1 WP3a part 1, before it merges: the claimed-name record for verified
      public website names (generation, expected hosting project, active state);
      a Site without a domain; rows written only when a challenge passes; the
      donor-portal record keeps its ID for gift intake. ~~Signed-in `surfaces`,
      `ready` via sign-in proof, `donor_portal_hosts` meaning a tenant-owned
      signed-in home, and no platform-host branch.~~ (Struck 2 December 2026,
      item 61: sign-in and signed-in surfaces stay on Core's own names.)
- [x] 2.2 ~~WP3b, re-scoped: the redirect to home with listed query values only;
      sign-in paths refused on Sites that are not home; the home lookup; no
      recorded allowlist entries.~~ (Struck 2 December 2026, item 61: no
      organization-owned name serves sign-in or accounts; sign-in hands off to
      Core's own name and all organization-owned names refuse sign-in and
      session routes — see task 7.3.)
- [x] 2.3 WP2c part 2: the operator area only on an Asym operations address,
      refused on every tenant domain (ruling 4).

## 3. N1: first proofs on tenant names

- [x] 3.1 ~~The routing proof under A: the front, the stamp and its key, base
      paths, form actions, Web Studio and the assistant, prefetch, `~<sub-role>`
      under a base path, one app rolled back alone. On failure, ruling 2's steps;
      no spend.~~ (Struck 2 December 2026, item 61: dashboards stay on Core's
      own names rather than under paths on an organization-owned domain.)
- [x] 3.2 Public-website media, upload and cache proofs on tenant names.
      ~~Sign-in and signed-in data reads/writes on tenant names; a home with no
      website at `/`.~~ (Struck 2 December 2026, item 61: no sign-in or
      dashboard-only home runs on an organization-owned name.)
- [ ] 3.3 The added function calls and outbound data measured and reported
      before N6 is built (ruling 7). (Reopened: Ruling 7 Vercel function-call
      and outbound-data figures await N6 measurement and committed report.)

## 4. N2: the organization from the domain

- [x] 4.1 Verified-name host resolution for organization-owned public websites.
      ~~The signed-in organization from the verified name; the organization ID
      and the chooser leave the address; `~<sub-role>` stays; the isolation
      check rebuilt and proved with two tabs under two roles on a tenant name.~~
      (Struck 2 December 2026, item 61: signed-in work stays on Core's own names
      rather than deriving signed-in scope from an organization-owned domain.)
- [x] 4.2 Page identity from the organization's record (name, base address,
      titles, social cards, install name); the footer credit off by default
      (ruling 3).
- [x] 4.3 Web Studio's cookie carries the chosen membership on Core's own name.
      ~~Refused when its organization differs from the tenant domain's.~~
      (Struck 2 December 2026, item 61: Web Studio runs only on Core's own
      names, never on an organization-owned domain.)

## 5. N3: serving under paths

- [x] 5.1 Reserved paths matched before CMS pages on public websites. ~~Base
      paths for the staff and missionary apps, the front's rewrites, the signed
      stamp, the renames to `/admin` and `/missionary`. Starts only after N1's
      routing proof passes.~~ (Struck 2 December 2026, item 61: no signed-in
      surface is served under paths on an organization-owned name.)

## 6. N4: first-party sign-in and protected mail links

- [x] 6.1 Sign-in screens call Core's routes only on Core's own names.
      ~~Registration, recovery, invitation and change of email through
      protected-action links on the organization-owned surface's verified
      name.~~ (Struck 2 December 2026, item 61: no sign-in, callback, session
      cookie or auth link landing runs on an organization-owned name.)
- [x] 6.2 Core's current-password check on every surface; rate limits per
      account and per address.

## 7. N5: onboarding and activation

- [ ] 7.1 Core's DNS challenge, the recorded proofs for organization-owned
      public website names (control, attachment, routing, HTTPS, readiness proof
      per task 7.4, and activation by the administrator), scheduled re-checks;
      an operator may start the first challenge (ruling 5); the first
      administrator's operator-issued link on Core's own name.
- [ ] 7.2 The no-holding-page move proved before any live website is onboarded
      (ruling 12).
- [ ] 7.3 Sign-in hand-off, signed-in checkout binding, host refusals and
      Core-hosted mailed links (N5 part 2, item 61 / Gate 17; required **before
      any organization-owned name is activated**): (a) a sign-in link on an
      organization-owned public website hands off to Core's own name, with
      return links targeting only public pages on the organization's own active
      names (checked against them against open redirect); (b) signed-in and
      repeat-gift checkout uses Core's donor `/checkout` route with the listed
      checkout query parameters and `sourceSiteId`, recognizes Core's donor host
      directly instead of falling back to a website when no `site_domains` row
      exists, and reads the signed-in donor session; the organization of the
      gift is the designation's (a fund or a worker belongs to exactly one
      organization, read on the server), the request acts only under a live
      donor membership of the signed-in person in that organization selected on
      the server (the carried selection of `ADR-0227`), and `sourceSiteId` is
      validated against that organization as attribution only — neither
      `sourceSiteId` nor a referrer ever selects the organization or the person
      (`ADR-0214`); two cases are defined and tested before this path is built:
      a person with donor memberships in several organizations (not refused: the
      designation decides) and a signed-in person with no donor membership in
      the designation's organization (ruled in the brief of N5 part 2; refused
      until it is); on an organization's own donor account address a designation
      of another organization is refused like an unknown one (`design.md`,
      amendment of 28 December 2026); guest giving on the organization's public website is
      unchanged; (c) five separate tested refusals on every organization-owned
      host (active or inactive): (1) the login page (and registration/recovery
      sign-in screens), (2) the auth callback (`/auth/callback`), (3) every
      session-cookie-setting route (such as `/api/auth/sign-in` and other
      session-cookie-writing auth routes), (4) every signed-in page
      (`/donor-dashboard`, Mission Control, missionary workspace, Web Studio),
      and (5) any session-cookie refresh on a public page (public-page
      middleware must never refresh a session or emit a session `Set-Cookie` on
      an organization-owned host); (d) every protected mailed link
      (registration, recovery, invitation, change of email) is issued on, and
      redeemed on, a name Core controls, for every organization whatever its
      home name; the function that resolves the link's host
      (`private.protected_link_host`) and the three issuers
      (`packages/api/src/auth/link-request.ts`,
      `packages/api/src/auth/invitation-link.ts`,
      `packages/api/src/auth/email-change-request.ts`) never produce an
      organization-owned name, tested with an organization whose home name is
      its own (no outstanding link has to be moved because no organization-owned
      name has been active). (Reopened for multi-membership donor checkout:
      parts (a), (c), (d), and single-membership checkout landed in N5 part 2,
      while `apps/donor/proxy.ts` and `packages/auth/principal/assignment.ts`
      currently reject dual active donor assignments on `/checkout`.)
- [x] 7.4 Website activation readiness proof changed atomically (N5 part 2, item
      61): define what proves an organization-owned public website ready once it
      carries no sign-in (DNS control, provider attachment, routing, HTTPS via
      the front probe, and tested refusal of sign-in/session routes rather than
      an `/admin` probe), and update the probe
      (`packages/api/src/domains/onboarding-service.ts`), the activation command
      (`activate_site_domain`) and the `public.site_domains` check constraints
      (`site_domains_sign_in_after_https` /
      `site_domains_activation_after_sign_in`) together in the same pull request
      (along with home designation, `reviewUrl` and onboarding checklist
      handling for website-only names). Until that pull request merges, all
      three stay as they are; never drop proof 5 alone. (Shipped via the
      approved expand-only retained-constraint design in
      `supabase/migrations/20261216010000_n5_2_readiness_refusals.sql`
      (#2997/#3009): `sign_in_ready_at` and its two constraints
      `site_domains_sign_in_after_https` /
      `site_domains_activation_after_sign_in` stay in place, while
      `private.record_site_domain_check` and `private.activate_site_domain`
      record and require passing `'refusals'` observations and refuse new
      `'sign_in_ready'` observations.)

## 8. N6: hardening

- [x] 8.1 Controls 1 to 7, applied by origin (item 61). **Core's own names only
      (session controls):** (1) the host-only `HttpOnly` `Secure` session
      cookie; (5) exact-address write checks by a signed-in person; (6)
      dashboard anti-framing and keeping nothing sensitive in browser storage;
      (7) the staff session gate (task 8.2). **Both organization-owned names and
      Core's own names (public-page protections, wherever a page renders):** (2)
      content security policy (sent report-only; enforcing it is task 8.3) and
      security headers on every page; (3)
      third-party scripts only on giving pages, plus the first-party data path
      and the browser-exception list with map tiles on map pages (ruling 7); (4)
      the four content gaps (the rich-text cleaner on published CMS content, a
      mail-image upload's extension, receipts' no-sniffing header, service workers
      refused); (6) framing protections where they apply to public pages.
      (Testing that a public page on an organization-owned host never sets or
      refreshes a session cookie belongs to N5 part 2 task 7.3, not N6.)
- [x] 8.2 The staff session gate on Core's own names (no staff session on an
      organization-owned name): 12 hours, 60 minutes idle, fresh proof for 10
      minutes (ruling 9). Live before WP11.
- [ ] 8.3 Send the content security policy as an enforcing
      `Content-Security-Policy` header, once a release has run with the
      report-only policy and its reports are read (N6 part 3h,
      `docs/security/content-policy.md`). Until then the policy reports and
      blocks nothing.

## 9. N7: replacement and loss

- [ ] 9.1 Public website domain replacement and loss: no detach while DNS
      points; fencing that generation; releasing a claim only after the hosting
      provider confirms removal. (Under item 61, organization-owned names carry
      no sign-in or session cookie, so per-host session tracking, session
      revocation and password reset under ruling 10 no longer apply.)
      Shipped by migration `20270357366970`. A fence marks one generation
      `fenced` for good, clears the Site's primary name and stops public
      serving at once, because `state` itself says `fenced` and every reader of
      `ready` or `active` therefore refuses it. The claim stays. Staff fence
      for `loss` or `replacement` with fresh proof; an operator also for
      `stranger_control` or `operator`. Only an operator releases, after DNS no
      longer points to Core or its hosting and the hosting read-back answers
      `not_attached`. The DNS check follows every CNAME hop and compares each
      name with Core's and Vercel's names and each address with every network
      registered to Vercel. A failed lookup, a CNAME loop, a chain of more than
      ten hops, an attached name, an unavailable provider and an operator's own
      record (`manual_operator_record`) all refuse and leave the name fenced.
      Generations never repeat and the evidence stays.
      Implemented and verified locally only: two organizations on disposable
      Postgres, and fakes for DNS and the provider. This item stays unchecked
      until a real Vercel read-back port that checks every Core project replaces
      `manual_operator_record`, and a release is verified against live DNS and
      Vercel. Until then no name can be released in production.
- [x] 9.2 Public website recovery after domain loss: operator-started successor
      website name and an optional spare website name. (Under item 61, donor,
      staff and missionary accounts stay on Core's own names and are not locked
      out by losing a tenant-owned domain, superseding ruling 11's home-loss
      account recovery.)
      Shipped by the same migration. A Site can hold a proved spare name while
      its primary keeps serving. `replace_site_primary_domain` moves the primary
      to a `ready` or `active` name of the same Site in one transaction,
      activates it when it is `ready`, and fences the old name there when asked.
      An operator starts the successor of a Site that had a primary with
      `start_first_domain_verification`, which needed no change, and cuts over
      with the operator form of the same command. The operator panel offers that
      start for a Site whose only names are fenced. Verified locally, as 9.1 is.
      Fence, replace and release stay API-only; no screen has buttons for them
      yet.

## 10. N8: release

- [ ] 10.1 Prerequisite: N5 part 2. A release check through a test
      organization-owned domain confirming public website serving and refusal of
      the login page, auth callback, session-cookie-setting and session-cookie-refresh routes and
      signed-in pages (item 61), plus a successful sign-in check on Core's own
      name, beside the three project health checks on Core's own names. (The command
      is `scripts/release/vercel-release.mjs check-domains`, described in
      `docs/ops/release-job.md`, "The domain release check". Open until it has
      passed against a hosted test domain with `--require-sign-in`,
      `RELEASE_SUPABASE_PROJECT_REF` and all three
      `VERCEL_<APP>_AUTOMATION_BYPASS_SECRET` values.)
