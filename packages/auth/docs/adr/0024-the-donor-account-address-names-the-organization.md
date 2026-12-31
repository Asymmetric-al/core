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
   every address in use answers as before. The variable is the only switch. A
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

5. **The shared address says the same to everybody.** While the zone is set,
   `/no-access` there asks nothing about the person and shows one sentence. A
   person with one donor account still works there. A claim cannot start there,
   because the page would otherwise tell people apart. `/forgot-password/address`
   there mails a person the address of each donor account they have. The proxy
   serves that page on the shared address alone, and only while the zone is set.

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

9. **A failed lookup never leads to the shared address.** With the zone set, a
   hand-off from a website that cannot learn the organization's address answers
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

## Consequences

- One more anonymous read for each request on such an address.
- Preview deployments have no second level, so they run without the zone.
- Until the login is separate, the identity provider keeps one recovery token
  for it: a recovery link asked for at a second organization ends the first one.
- The login behind two addresses is still one login. Its password, its email
  address and "sign out other devices" are shared.

## Proofs

`tests/unit/auth/donor-account-{zone,name}.test.ts`,
`tests/unit/auth/account-tenant-header.test.ts` and
`packages/auth/donor-account-tenant.test.ts` cover the address, the header and
the selection. `tests/unit/front/donor-admission/donor-account-address.test.ts`
drives the donor proxy with the zone set and unset.
`tests/unit/acceptance/issue-2671/donor-account-names.realstack.acceptance.test.ts`
proves the labels, the grants and the gifts on a real database.
