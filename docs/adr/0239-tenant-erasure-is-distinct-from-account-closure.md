# ADR-0239: A tenant's erasure of a person stops at that tenant; closing an account is the person's own act

**Status:** Accepted on 2026-11-17 by the owner's instruction to implement the
CRM, CMS and database plan ([AL-2688](https://github.com/Asymmetric-al/core/issues/2688)).
What erasure and closure do to published content about a worker is the plan
section 15.1 default taken under the implementation record (D-06), not a fresh
owner ruling: erasure withdraws that content one way, and closure changes no
organization's records. Amended 2026-12-22 by
[ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md), and 2026-12-29
for donor logins that belong to one organization (AL-2671).

This records target intent. It does not say that anything is built; see the
[implementation record](../audits/core-crm-cms-database-implementation-record.md).

## Context

One login is shared across organizations (ADR-0214), so ending it would lock a
person out of every other organization they belong to, and no organization may
change another's records. The Auth admin API's default hard delete would cascade
to the profile and is refused outright for anyone who wrote a care note (audit
NR-43). Stored avatar, cover and editor images sit in public buckets under the
person's folder, and no database row removes them (NR-51).

## Decision

1. **Erasure is a tenant command.** A tenant administrator with `people.erase`
   and a reason anonymizes that tenant's Party and the mutable records about it,
   removes that tenant's account link and the person's memberships there, and
   applies the retention rules. It first records a stop on the Party's live
   monthly commitments in the tenant and keeps the provider identifiers and the
   stop obligation until the provider confirms. It never changes the profile, the
   login, its sessions or another organization's records, and it is refused for
   the tenant's last administrator. Posted rows and receipt facts are untouched.
   So are posted journal entries, which name a person only by Party key
   _(added 2026-12-22 by [ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md))_.
2. **Erasing a worker withdraws what is published about them, one way and in the
   same transaction:** the subject's live releases are withdrawn, as a
   restriction withdraws them, and the approved profile revision and updates are
   marked withdrawn. No command restores them. No image in custody is deleted.
3. **Closing an account is a platform command only the account's owner can call,**
   from their own session with fresh proof: a one-time code sent to the login's
   address and entered in the same session. It records a stop on the person's own
   live monthly commitments, anonymizes the profile, removes every account link
   and membership of that login, then soft-deletes the login through the Auth
   admin API and revokes its sessions. The `auth.users` row stays, so authorship
   keys survive. It is refused while the login is a tenant's last administrator.
   Each organization's Party stays until that organization erases it, and
   published content about the person stays until that organization withdraws it.
4. **Both queue the removal of the person's stored images:** erasure those under
   the tenant's folder, closure those under every tenant's. The addresses that
   named a removed object are cleared with it.
5. **Closure stamps the profile as closed,** and the profile's own-row policy
   refuses any write after that, because an access token already issued stays
   valid for up to an hour.
6. **A login is otherwise ended only when a platform operator locks a compromised
   one,** which is a ban, not a delete (ADR-0228).

## Amendments

### 2026-12-29: A donor login that belongs to one organization

Decision 1 spares the login because several organizations share it. Since the
owner's decision of 28 December 2026
([ADR-0214](0214-path2-tenant-isolation-with-shared-native-credential.md)) a
donor account can have a login of its own, which serves one organization and
nobody else. For such a login:

- **Erasure at its organization ends the login too.** The command anonymizes its
  profile, soft-deletes the login through the Auth admin API and revokes its
  sessions. An email address that was only reserved there, with no login yet,
  goes in the same command. The person's logins at other organizations, and a
  login that several organizations share, stay as decision 1 says.
- **Closing the account closes that one donor account.** The proof is a code sent
  to the donor's email address, never to the login's generated address. Decision
  3 applies unchanged otherwise. The same person's accounts at other
  organizations have logins of their own and stay open.
- **The email address goes with the login.** `private.donor_logins` holds it. When
  the login is deleted at the auth server, softly or not, the database deletes
  that row in the same transaction
  (`20270357366800_al2671_donor_login_release.sql`). A later sign-in with the same
  address at that organization starts a new login that knows nothing of the old
  one. The database refuses either deletion while the login still has an account
  link or an active membership, so both commands end those first.

The database commands and their follow-up work are described in the
[identity operations guide](../ops/identity-lifecycle.md). See that guide for
the remaining activation checks.

## Consequences

- A closure whose Auth call failed is finished by re-running it; the soft delete
  and session revocation are safe to repeat.
- Release rows are immutable, so the stored body of a withdrawn page still holds
  what it said. What erasure does with those stored bodies is part of the owner's
  erasure decision (council record C.8, reservation 12).

## Source

- [Plan, section 5.5](../audits/core-crm-cms-database-target-architecture.md#55-revocation-sensitive-data-and-operators)
  and the erase and close-account rows of
  [section 8.1](../audits/core-crm-cms-database-target-architecture.md#81-which-operations-are-atomic-and-where-the-transaction-lives)
- Work package WP10
- Related: [ADR-0214](0214-path2-tenant-isolation-with-shared-native-credential.md),
  [ADR-0216](0216-non-destructive-source-governed-replayable-donor-merge.md),
  [ADR-0229](0229-per-page-releases-and-two-publish-commands.md)
