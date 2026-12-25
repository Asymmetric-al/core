# 0022. `/no-access` tells a signed-in member, and nobody else, that their organization is suspended

**Status:** Recorded on 2026-12-22 with AL-2671 FR-75 (f). It describes the
code as it is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

**Amended** on 2026-12-24 with AL-2671 FR-130: decisions 4 and 5 now also cover
staff and missionaries on Core's own address.

## Context

While an organization is suspended, the database counts none of its
memberships as active, so every surface refuses its people and sends them to
`/no-access`. The page said "Your account does not have permission", which
blames the account for the organization's status. The page is public, and
that an organization is suspended is not public: only its own members may
learn it there.

## Decisions

1. **One question, one owner.** `isSuspendedMember(roleClass)` in
   `suspended-member.ts` answers for all three pages. It acts on the
   caller's own session client and never on a service-role one, and its
   answer changes a sentence: it resolves no assignment and admits nobody.

2. **Every doubt gives the general text.** The answer is `false` without a
   user the provider confirms (the cookie's own claim is not enough), when
   the request carries no verified name while `CORE_SERVE_UNDER_PATHS=1`,
   when a read fails or is malformed, and on any thrown error. The page's
   metadata and its prerendered shell always carry the general text, and the
   sentence streams in for the one request. The sentence has its own
   `Suspense` boundary, so Mission Control's page never shows the skeleton in
   `apps/admin/app/(auth)/loading.tsx`. That boundary is for
   `register/page.tsx`, which awaits the session and could not be prerendered
   without one.

3. **An active membership of the surface's own class ends the question.**
   That person was refused for another reason, so the general text is the
   true one.

4. **Which organization.** On an organization's verified name, that
   organization and no other. On Core's own address, which names none, the
   donor app asks about every suspended organization the person gives to, and
   Mission Control and the missionary workspace ask whether the person works
   for a suspended one, as staff or as a missionary. Neither names the
   organization.

5. **Membership is decided by the database.** The donor app reads
   `current_user_suspended_donor_assignments()`, which returns the caller's
   own live donor rows in `suspended` organizations. The other two have two
   questions. On Core's own address they call
   `current_user_in_suspended_organization(role)`, which answers yes or no: yes
   only while the signed-in person holds a live, unrevoked membership of that
   class in a `suspended` organization, and, for a person whose staff session
   has a time limit, only while that session is current. It takes no
   organization and no person, returns no id and no name, and answers no to
   everyone else, a person whose own membership has ended included. On an
   organization's name they call `resolve_command_assignment(tenant)` with the
   organization the verified name gives, and accept one refusal only: `42501`
   with the message
   `tenant_guard: tenant is not active`. The database raises it after it has
   found the caller's live row in that tenant, so a non-member and a former
   member get a different refusal and the general text. Neither the code
   alone nor any other message counts.

## Consequences

- That refusal does not separate `suspended` from `closed`, so Mission
  Control and the missionary workspace say "suspended or closed". The donor
  reader is exact, and the donor page says "suspended".
- On Core's own address a member of a `closed` organization reads the general
  text: both readers there answer for `suspended` only.
- An application that runs on a database without the function reads an error
  and shows the general text, as before.
- Staff and missionaries still read the general text once their staff session
  has ended, and, on their organization's own name, while they hold several
  live rows there.

## Proofs

`tests/unit/auth/suspended-organization-no-access.test.tsx` renders the three
pages for members, anonymous callers, rejected sessions, non-members, former
members, members of another suspended organization and failed reads, on
Core's own address and on an organization's name. It also holds back the
database's answer to read what every visitor is sent first, and reads each
page's metadata.
`tests/unit/acceptance/issue-2671/suspended-member-notice.realstack.acceptance.test.ts`
asks the database as each of those people.
`tests/unit/acceptance/issue-2258/rpc-contract.acceptance.test.ts` lists
`suspended-member.ts` among the files that may use the assignment reader.
