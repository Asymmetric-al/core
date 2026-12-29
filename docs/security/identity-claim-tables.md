# Identity claim and invitation tables

Owner: #2255 (#506 slice b). Migration:
`supabase/migrations/20261025090000_account_claim_and_invitation_tables.sql`.
Rollback: `supabase/migrations/rollback_20261025090000_account_claim_and_invitation_tables.sql`.

Two tenant-scoped tables are the durable record for the later claim (#509) and
invitation (#510) flows. This slice is schema only: no app code reads or writes
them yet.

- `public.account_claim_requests` is one request to claim a donor record.
- `public.legacy_account_invitations` is one single-use, revocable, expiring
  invitation bound to a legacy donor. It is the lifetime record of the minted
  Supabase link or OTP, stored as a hash only (see
  [Link token rule](#link-token-rule-q16)).

## Columns

Both tables share these columns and keys:

| Column                     | Rule                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `tenant_id`                | `uuid NOT NULL`, references `tenants(id)`                                                      |
| `id`                       | `uuid NOT NULL DEFAULT gen_random_uuid()`; primary key `(tenant_id, id)`                       |
| `donor_id`                 | composite FK `(tenant_id, donor_id)` to `donors(tenant_id, id)`                                |
| `email`                    | `text NOT NULL`, the raw value as entered                                                      |
| `email_normalized`         | generated: `public.normalize_email(email)` (#2254); a blank email is rejected (`23514`)        |
| `created_at`, `updated_at` | `timestamptz NOT NULL DEFAULT now()`; no trigger, so the writers in #509/#510 set `updated_at` |

`email_normalized` is `GENERATED ALWAYS … STORED`, so it follows every change
to `email` and can't be written directly (`428C9`). The rule is the one in
[identity-email-normalization.md](identity-email-normalization.md); nothing here
applies a second rule.

`account_claim_requests` also has:

| Column                           | Rule                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------- |
| `donor_id`                       | nullable: a claim may not have a matched donor yet                                |
| `requested_by`                   | the requester's `auth.users.id`, that is `auth.uid()` (Q15); `ON DELETE SET NULL` |
| `status`                         | `pending` (default), `verified`, `approved`, `denied` or `expired`                |
| `match_type`, `match_confidence` | nullable `text`; the matcher (#508/#509) adds their value sets later              |
| `reason`                         | nullable `text`                                                                   |
| `resolved_by`, `resolved_at`     | the resolving staff user (`auth.users.id`, `ON DELETE SET NULL`) and time         |

`legacy_account_invitations` also has:

| Column                      | Rule                                                                        |
| --------------------------- | --------------------------------------------------------------------------- |
| `donor_id`                  | `NOT NULL`: every invitation is bound to one donor                          |
| `invited_by`                | nullable `auth.users.id`, `ON DELETE SET NULL`, so later bulk issuance fits |
| `link_token_sha256`         | `bytea`, exactly 32 bytes, unique where set                                 |
| `link_token_expires_at`     | set if and only if `link_token_sha256` is set                               |
| `status`                    | `sent` (default), `accepted`, `expired` or `revoked`                        |
| `expires_at`                | `timestamptz NOT NULL DEFAULT now() + interval '7 days'`                    |
| `revoked_at`, `accepted_at` | nullable                                                                    |

Statuses are `text` with a `CHECK`, not native enums; any other value fails with
`23514`. Status transitions and lifecycle rules (such as `accepted_at` set only
when `accepted`) belong to #509/#510, not to this schema.

A row can never reference a donor in another tenant: the donor FK includes
`tenant_id`, and FK checks ignore RLS, so the key itself is the guard (`23503`).

## Access

Both tables have ENABLE and FORCE row level security. Every policy is
`FOR SELECT TO authenticated`.

| Role            | `account_claim_requests`                                                                                      | `legacy_account_invitations`                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `anon`          | no privilege (`42501`)                                                                                        | no privilege (`42501`)                                                  |
| `authenticated` | `SELECT` only. Rows where `authz.has_staff_membership(tenant_id, NULL)`, or where `requested_by = auth.uid()` | `SELECT` only. Rows where `authz.has_staff_membership(tenant_id, NULL)` |
| `service_role`  | `ALL` (bypasses RLS)                                                                                          | `ALL` (bypasses RLS)                                                    |

The policies are `account_claim_requests_staff_select`,
`account_claim_requests_requester_select` and
`legacy_account_invitations_staff_select`.

Since the second release of WP2b (AL-2675,
`20261119135300_request_tenant_policies.sql`), the two staff policies read
`tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT
authz.assignment_is('staff'))`: staff see a tenant's rows only when the request
names that tenant and its one assignment there is a staff row. The requester's
own read is unchanged, a named exception that ends in WP5
(`docs/security/tenant-policy-exceptions.json`; activation review Q4). It shows
the claimant `donor_id`, `match_type`, `match_confidence` and `resolved_by`;
WP5, which builds account claims, decides what a claimant sees.

The contract the acceptance suite checks:

1. **Staff isolation.** A user with an active `staff` membership in tenant A
   sees every A claim request and invitation and none of tenant B's. Inactive
   staff see nothing. `INSERT`, `UPDATE` and `DELETE` by any signed-in user fail
   with `42501`, so B's rows can't change.
2. **Own requester.** A signed-in user sees exactly the claim requests where
   `requested_by = auth.uid()`, with or without a membership, and none of
   anyone else's. They see the whole row, including match fields and
   `resolved_by`. They can't insert a request (`42501`).
3. **Non-staff and anon.** A non-staff user sees zero invitations. `anon` holds
   no privilege on either table, and `authenticated` holds `SELECT` and nothing
   else.
4. **Link token.** See the rule below.

The migration runs `REVOKE ALL … FROM PUBLIC, anon, authenticated` before its
grants. Hosted Supabase otherwise gives new `public` tables default grants to
`anon` and `authenticated`, which CI's plain Postgres doesn't show.

## Link token rule (Q16)

An invitation stores only a **SHA-256** hash of the link token plus that
token's expiry. It **never** stores the raw link, OTP or token.

- `link_token_sha256` is SHA-256 over the UTF-8 bytes of the exact token the
  redemption endpoint will receive. `CHECK (octet_length(...) = 32)` rejects
  anything else with `23514`: a raw URL, a 6-digit OTP, a hex string, or
  Supabase's 28-byte `hashed_token`.
- Supabase's `hashed_token` (the `token_hash` that `verifyOtp` accepts) is
  itself a bearer credential: it signs a user in. So it must be hashed again
  with SHA-256 before it is stored; storing it raw breaks this rule.
- `action_link` and `email_otp` from `generateLink` are never stored.
- The hash and `link_token_expires_at` are both set or both NULL (`23514`).
  The link's own expiry is shorter than the 7-day `expires_at` of the
  invitation, so they are separate columns.
- A hash is globally unique (`23505`).
- No other column on either table names a token, OTP, link, secret or URL.

## Writers

Only server-side code writes these tables. The claim flow (#509) writes
`account_claim_requests`, and the invitation flow (#510) writes
`legacy_account_invitations`, both through `service_role`. `service_role`
bypasses these policies, so those writers must scope every query by tenant in
code (the service-role allowlist and `tenant_guard`). The schema gives no
protection against a mis-scoped service-role write.

## Rollback and order

- Apply after #2254: the generated columns call `public.normalize_email`.
- Roll back with
  `rollback_20261025090000_account_claim_and_invitation_tables.sql`, which
  drops both tables and with them their policies, indexes and grants. Nothing
  else changes.
- Roll this back **before** #2254's rollback. Dropping `public.normalize_email`
  fails while these generated columns exist.
- Once #509/#510 write real rows, the rollback deletes them. Decide before
  running it.

## Deploy: lock timeout

The forward file runs `SET LOCAL lock_timeout = '5s'` right after `BEGIN;`.

- Creating the foreign keys takes `SHARE ROW EXCLUSIVE` locks on
  `public.tenants`, `public.donors` and `auth.users`, held until `COMMIT`. They
  block writes to those tables, not plain reads. Without the timeout, a
  long-running transaction that holds a conflicting lock (for example one that
  has written to `donors`) would make the migration wait, and every later write
  to that table, `auth.users` included, would queue behind it.
- On SQLSTATE `55P03` (`lock_not_available`) the transaction rolls back and
  nothing is applied. Re-run it in a quiet window.
- `lock_timeout` bounds only the wait to acquire a lock, not the time spent
  once the lock is held.

## Since WP5 (AL-2678)

WP5's first part (`20261125050500_account_claim_commands.sql`, rulings W5-R4
and W5-R5) changes `account_claim_requests`:

- The requester's own read, `account_claim_requests_requester_select`, is
  dropped with its pin in `docs/security/tenant-policy-exceptions.json`. A
  signed-in claimant reads no row of the table. The claimant sees a request
  only after proving the address: `public.account_claim_status(tenant)`
  returns the status, `created_at`, `updated_at` and `resolved_at` of the
  caller's own requests in that tenant whose token the caller redeemed, and
  nothing else (ruling on review finding B4: an unproven request would tell
  whether the organization holds an unclaimed donor with the caller's
  address). It returns no row when the request's `x-asym-tenant` is missing,
  malformed or names another tenant. The staff policy and `SELECT` for
  `authenticated` stay.
- The claim's proof: `token_sha256` (the SHA-256 of the UTF-8 bytes of the
  claim token, exactly 32 bytes, unique where set; the raw token is never
  stored), `token_expires_at` (set with the digest, 24 hours after issue,
  `private.account_claim_token_lifetime()`), `token_redeemed_at` and
  `donor_email_at_issue`, which a token cannot lack. These are the only
  columns of the table that name a token; the rule above for invitations is
  unchanged. The command role may update only `status`, the four token
  columns, `resolved_at` and `updated_at`.
- Writers: `tenant_guard.start_account_claim(tenant)` and
  `tenant_guard.redeem_account_claim(tenant, token)`, on the signed-in
  caller's token through their `public` wrappers, and the worker step
  `tenant_guard.issue_account_claim_token(tenant, claim, digest)` on the
  service key through `public.issue_account_claim_token(claim, digest)`, all
  under the guard's `tenant_guard_isolation` policy. Start and redeem refuse
  (`42501`) a request whose `x-asym-tenant` is missing, malformed or names
  another tenant than the argument. Starting a claim answers
  `{"status":"received"}` whatever the outcome, a conflict between two starts
  included; every failed redemption answers `{"status":"refused"}`, a race
  lost on the link included; the outcome is written to `audit_logs` only. A
  platform operator is never linked or given a membership, and a soft-deleted
  login has no confirmed address. At most one open claim of one login on one
  donor exists at a time.

## Since WP5's claim, pull request A (AL-2678)

`20261226010000_wp5_claim_a_proof.sql` adds `donor_email_revision_at_issue`,
the claimed donor's address revision at the token step, read from the private
table `private.donor_email_provenance`, which no API role can read or write.
The token step writes it beside `donor_email_at_issue`, and the redemption
compares both, so a donor whose address changed since, even back to the same
address, is refused. The command role may also update that column. Only an
address a gift or staff proved is claimable, and the token step and the
redemption both refuse a record another login gave to or is giving to under
that address. A login's new request in an organization closes its open
claims there (status `expired`, `resolved_at` set) after locking them without
waiting, so a login holds at most one open claim in an organization; a start
that meets another of the login's starts under way, or an open claim the
token step holds, records `claim_already_open` and opens nothing.

## Since a donor can claim an imported record (AL-2671 FR-114)

`20270357366622_al2671_imported_donor_claim.sql` lets an administrator confirm,
for a whole import, that its addresses came from the donors.

- `private.import_address_confirmations` holds one row for each import: the
  statement (`donor_addresses_v1`), who made it, under which assignment and
  when, and the same three facts for its withdrawal. A new confirmation after a
  withdrawal replaces the row; every reason stays in `audit_logs`
  (`import.addresses_confirmed`, `import.addresses_withdrawn`).
- `tenant_guard.confirm_import_addresses(tenant, batch, action, reason)` is the
  only writer. It needs a tenant administrator's staff assignment with
  `imports.commit`. A confirmation needs an import that is being written or is
  committed and that nobody began to reverse. A withdrawal is always accepted.
- `private.donor_email_provenance` does not change: an imported address stays
  `unproven`. `private.account_claim_donor` and `private.account_claim_donor_by_id`
  report it as `staff` while `private.import_address_confirmed(tenant, donor)`
  is true. Start, token step and redemption each read it, so a withdrawal or the
  start of a reversal refuses a link that is still open.
- It is true only for an active, unarchived, unrestricted individual whose
  address is still the one the import wrote (revision 1) and is not a shared
  mailbox name (`private.is_shared_mailbox_name`: `office`, `info`, `giving` and
  the like, and reserved example domains).
- An import can omit the donor type. Confirmation of an address never assigns
  a party kind. A recorded organization or household is ineligible even when
  the donor type defaulted to individual. Recording that fact stops a pending
  claim at issue or redemption. It leaves completed claims alone.
- It is false for an address that another person of the organization also uses:
  somebody recorded in `public.crm_shared_mailboxes`, or a second donor whose
  address is the same once hidden characters are removed
  (`private.crm_email_key`). The second look reads the partial index
  `public.donors_non_ascii_address_idx`, because two different addresses with one
  key are possible only when one of them holds a character outside U+0021 to
  U+007E. A merged record counts for its survivor. Because every step reads it,
  a link that is already sent stops working as soon as such a person is recorded.
- A confirmation links nobody and sends nothing. A claim that finished stays
  after a withdrawal.
- A withdrawal also closes the pending claims of donors who came from that
  import (`donors.import_batch_id`) and whose address nothing else proves
  (`status = 'expired'`), locked in id order after the import's row, so
  confirming the import again does not revive a link sent before. Claims of
  donors from another import stay as they are.

`20270357366623_al2671_registration_link_claims_record.sql` lets the link that
finishes a new account prove the claim as well, for any donor record the claim
rules allow.

- `tenant_guard.issue_account_claim_after_link` gives a pending claim its token
  only while the same login holds the open landing of its registration link to
  the same address in the same organization. It uses
  `tenant_guard.issue_account_claim_token`, so every check of the token step
  stays, and `redeem_account_claim` still links.
- It gives none unless `protected_action_links.names_giving_history` is true for
  that link: its mail named the account and the giving history.
  `public.issue_registration_link` sets it. A link from before the change, or
  one the older `issue_site_protected_link` stores, finishes the account alone,
  and its page says only that; the donor can still ask for a claim link.
- It answers only whether a token was issued. The service key alone may call it.
- `public.reset_unconfirmed_login` takes the password, the names and the picture
  from a login that still awaits its confirmation, in `auth.users` and in its
  profile, before the address is confirmed. It asks and changes under the lock
  of the login's row, so it changes nothing for a confirmed login, however late
  the call arrives.
- `private.login_confirmation_attempts` holds one reserved signup attempt per
  login. It stores the login ID, link ID, start and confirmation deadline.
  It holds no credential. RLS is enabled and forced. The browser roles and
  service role have no table privileges. Removing the login or link removes
  the row. A newer attempt replaces it.
- `tenant_guard.login_confirmation` requires the original live landing, including
  the same invitation if any. The private helper verifies the login reservation
  and an unconfirmed login with no password before recording the attempt. A
  retry requires confirmation within that reservation, a provider sign-in and
  no password. Storing the session changes the seal and ends this path. A
  rollback waits for writers and refuses to remove a live attempt on the first
  seal, even if the registration did not name giving history.
