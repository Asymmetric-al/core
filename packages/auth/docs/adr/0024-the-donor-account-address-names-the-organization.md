# 0024. The donor account address names the organization

**Status:** Recorded on 2026-12-28 with AL-2671 FR-59 and FR-87. It describes
the code as it is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

**Accepted records this code implements:** ADR-0214 and ADR-0227, each as
amended on 2026-12-28.

## Context

Each organization's donor account has its own address on a name Core controls,
`<label>.<DONOR_ACCOUNT_ZONE>`. Cookies and browser storage already belong to
one host, so two addresses are two separate sessions in one browser. What was
missing is a trusted statement of the organization for each request.

## Decisions

1. **Off by default.** Without `DONOR_ACCOUNT_ZONE` there is no such address,
   `readAccountTenantState` answers `absent` whatever a request carries, and
   every address in use answers as before. Mailed links and logins of their own
   also need the zone in the database (`private.core_surface_hosts.account_zone`);
   `docs/ops/environments.md` (5.10) has the order. A
   name two or more labels below a Core suffix is where such addresses lie, so
   without the variable the donor proxy answers it `503` before anything else
   (`isUnswitchedDonorAddress`), unless a setting names that host itself.

2. **The donor proxy asks once, first.** `donor-account-zone.ts` reads a host as
   one label under the zone, outside it, or invalid. `donor-account-name.ts`
   asks `resolve_donor_account_name` for the label, with the anonymous client
   and the time limit of the verified-name lookup. The proxy decides on the
   answer before any other route: an unknown or invalid label is `404`, a failed
   lookup is `503`, and neither falls through to the shared address.

3. **One header, one writer.** The proxy sets `x-asym-account-tenant`. The name
   is in `PAGE_SCOPE_HEADERS`, so all three apps strip it from every incoming
   request, whether or not the zone is set.

4. **The address selects, a live membership authorizes.** `getAuthContext`
   narrows the donor assignment to the address's organization. A request that
   claims another one is refused, not switched. So are a role class other than
   donor and a verified name of another organization. `suspended-member.ts` and
   the donor admission reads ask about that organization alone.

5. **The shared address forwards a sole account.** With the zone set, a
   signed-in portal visit by GET or HEAD counts the organizations where the
   person has an active or suspended donor account. If there is exactly one,
   its current address receives the same path and query. A visit to
   `/no-access` goes to `/` there and a sign-in link drops a `next` that would
   lead back to `/no-access`. People with several accounts or none see the
   same page at `/no-access`.

   A page load ends the shared session before forwarding. The person signs
   in at the organization's address. If the apps share one host under paths
   and the login has an active staff or missionary role, the session stays
   open and `/no-access` still offers **Switch account** on the shared host.
   HEAD and navigation data requests leave the session alone. Prefetches and
   transport paths stay on the shared host. The donor build keeps the router
   headers with `skipProxyUrlNormalize` when the zone is set.

   Checkout, protected actions, hand-offs and API calls stay on their
   original host. A claim cannot start on the shared address.
   Only the shared address serves `/forgot-password/address` while the zone
   is set. It mails the person the address of each donor account they have.
   On an organization's own address the path leads to `/login`, as `/register`
   and `/forgot-password` do.

6. **A staff time limit still counts.** A login that also holds a staff role
   keeps the staff limit and its sign-out on a donor account address. Only the
   words change: they name neither staff work nor an organization.

7. **A gift belongs to the address's organization.** The app sends
   `account_organization` with a signed-in gift, a monthly gift and a restart.
   The database compares it with the organization of the fund, the worker or the
   earlier gift and refuses a difference like an unknown target.

8. **A label is not the slug.** It is copied from the slug once, because
   bookmarks and mail carry it. A slug that is reserved, taken or not a host
   label becomes `org-` and the organization's id. The down file of the migration
   keeps the labels, so an address never passes to another organization while its
   own exists.

9. **A website keeps its hand-off links.** If the website cannot read the
   label, its links use the hand-off on the shared address. That hand-off
   reads the label again. If it still cannot find the address, it answers
   `503` with a link that tries again, and sets or ends no cookie. An address
   that carries an organization mails a recovery link only to a person with a
   live membership there, whether or not they have others; the answer on the page
   is the same for everybody.

10. **The database decides where a link opens.** `private.protected_link_host`
    stays the one rule. It answers the organization's own address once the
    release step has written the zone (`docs/ops/environments.md`, 5.10). A link
    mailed before keeps working on the shared address until it expires. A
    doorway accepts a link whose host is another current or earlier address of
    the same organization, never of another.

11. **Mail belongs to the address's organization.** On such an address recovery,
    registration, the claim, the change of address and the monthly gift proof
    are sent by its organization. Their limits count for the organization and
    the email address together (`issuance-keys.ts`), so requests at one
    organization do not use up another's. The shared address keeps its own
    count for all organizations together.

12. **"Email me the address of my account".** The page has one field and one
    answer. What Core knows about the email address is read after the answer.
    Each organization with a live donor account mails its own address from its
    own sender, under its own suppressions and lease, to the login's stored
    address. No mail names another organization. A suspended organization sends
    this mail and recovery, because its donors can still stop a monthly gift.

13. **An earlier label leads to the current one.** `GET` and `HEAD` answer `308`
    to the same path on the organization's current address. Any other method is
    served where it was sent.

14. **Sign-in starts with the email address.** On such an address `/login` asks
    for the address alone and mails one link and one code
    (`packages/api/src/auth/account-sign-in.ts`). Core keeps that issuance
    itself and asks the identity provider only after the link was pressed or
    the code entered, so a mail from one organization ends none from another.
    The page answers before Core reads anything about the address. The link
    signs in the browser that presses it. The code works in the browser that
    asked. When the provider starts no session, Core gives the issuance back,
    so the same link and code work again until the mail ends. A gift that waits
    in the browser goes on after the sign-in while guest giving is open, or for
    a person with a giving record.

15. **One place finds or creates the login of a sign-in.** That is
    `account-login.ts`. Registration reserves its login in `link-request.ts`,
    through the same database command. The email address comes from the issued
    link, never from the login or its token, so a login of its own for each
    organization changes that file and not the flow.

16. **A password works on the same page.** It signs in a person with a donor
    account at the address's organization, active or suspended. Everybody else
    gets the answer for a wrong password. After a sign-in by mail the person can
    set a password for 60 minutes, once, on the page that recovery uses.

17. **`/register` and `/forgot-password` lead to sign-in there** and keep the
    page the person came for. The shared address keeps both pages, and links
    mailed before keep working.

18. **Two cookies, no name of Core.** `packages/auth/sign-in-ask.ts` names the
    cookie of the browser that asked, which holds the return page of each recent
    request and is not readable by scripts, and the mark that makes the next page say once which
    account is signed in. Both carry the `__Host-` prefix wherever the session
    cookies do. The other cookies carry no name of Core there either: record
    0025 lists them.

19. **Every identity screen names the organization.** `lib/core-metadata.ts` in
    the donor app decides the title. When the name cannot be read, the page
    fails and does not show Core's name. A mailed link then answers `503`, uses
    nothing up and works afterwards. Pages that cannot ask, the global
    error page and the not-found page among them, show no name at all.

20. **Checkout, the legal pages and the page about the product too.**
    `app/(public)/site-chrome.tsx` in the donor app gives them the
    organization's title, header and footer on such an address, and the name in
    the header leads to the portal. There is no website there, so no website
    menu and no credit line. The legal documents still name the operator, and
    the page about the product its product and license.

## Consequences

- One more anonymous read for each request on such an address.
- Preview deployments have no second level, so they run without the zone.
- Until a donor account opened before the zone is moved to a login of its own,
  the identity provider keeps one recovery token
  for it: a recovery link asked for at a second organization ends the first one.
- Until then the login behind two addresses is one login. Its password, its email
  address and "sign out other devices" are shared.
- Sign-in mails have their own limit: 3 for each email address, together with
  the other mails to it, and 30 for each visitor in 15 minutes. The page gives
  the same help to everybody, because it cannot tell whether a mail was sent.
- Until then, signing in by mail ends a recovery link that the
  same person asked for elsewhere.
- When the provider's answer to a sign-in is lost, one session stays there whose
  tokens nobody received. The next sign-in by mail works beside it.
- When two tabs ask for a sign-in mail at the same moment, the browser may keep
  only the later request: the other mail's code is then refused, its link signs
  in but opens the start page, and a new mail helps.

## Proofs

`tests/unit/auth/donor-account-{zone,name}.test.ts`,
`tests/unit/auth/account-tenant-header.test.ts` and
`packages/auth/donor-account-tenant.test.ts` cover the address, the header and
the selection. `tests/unit/front/donor-admission/donor-account-address.test.ts`
drives the donor proxy with the zone set and unset.
`tests/unit/acceptance/issue-2671/donor-account-names.realstack.acceptance.test.ts`
proves the labels, the grants and the gifts on a real database.
`tests/unit/packages/ui/email-first-screen.test.tsx` and
`tests/unit/packages/ui/signed-in-notice.test.tsx` drive the sign-in screen and
the notice. `tests/unit/apps/donor/account-address-pages.test.tsx` covers the
pages that lead there, the time to set a password and the page for a person
without giving history, and `tests/unit/apps/donor/identity-brand.test.tsx`
the name on every identity page and in the frame of the public pages.

`tests/unit/auth/sign-in-{link-request,code,at-organization}.test.ts` and
`tests/unit/auth/doorway-sign-in.test.ts` cover the routes and the doorway.
`tests/unit/apps/donor/email-sign-in-answers.test.tsx` sends their real answers
through the screen.
`tests/unit/acceptance/issue-2671/donor-email-sign-in.realstack.acceptance.test.ts`
proves the issuance on a real database, and
`tests/unit/acceptance/issue-2671/donor-email-sign-in.localstack.test.ts` the
whole sign-in against the installed identity provider.
`tests/e2e/auth-donor-email-sign-in.spec.ts` drives it in a browser.
