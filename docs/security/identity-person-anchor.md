# Identity person anchor (removed)

> **Removed on 25 November 2026.** `supabase/migrations/20261125050300_drop_persons_scaffold.sql`
> dropped `public.persons`, both `person_id` columns, their constraints and their
> field-policy rows. `public.parties` and `public.account_links` replace them
> ([ADR-0213](../adr/0213-profile-claim-anchor-and-reserved-person-foundation.md)).
> The sections on the anchor and the seams are history. The finding on
> `profiles.tenant_id` at the end is still referenced.

## What a donor login is

`public.account_links` connects a login to a Party. For a donor account opened
while a donor account zone is configured, that login is a **donor login**: one
native login for one organization and one email address
([ADR-0214](../adr/0214-path2-tenant-isolation-with-shared-native-credential.md)).

- The auth server knows a generated address, `<32 hex>@donor-login.invalid`,
  that receives no mail. The donor's email address, the mailbox, is in
  `private.donor_logins`, once per organization. No role holds a grant on it.
- The database binds a donor login to its organization and to the donor role.
  It never gets a staff or missionary membership, and its generated address
  never changes.
- A person with a staff or missionary login and a donor account has two logins.
  Neither gives access to the other, and no page and no answer says that they
  belong together. Two donor logins with the same mailbox are two logins too.
- Inside the database `private.person_logins` connects them, only to protect the
  person and to keep people out of their own case, claim or access. A move or the
  same confirmed mailbox connects two logins, and an address change keeps the
  connection. When a staff login leaves an address that a donor account still
  uses, that address connects nobody new, because the organization can give it to
  someone else. A rule of that kind asks it instead of reading `account_links` for
  one login. A test lists the functions that may read one login only, in
  `tests/unit/acceptance/issue-2671/one-login-readers.ts`. They serve the caller's
  own account, write or move the link, start from a record, or ask whether a login
  exists. A rule that keeps a name back, or keeps people out of their own case,
  claim or access, doesn't belong in that list.
- Code reads a signed-in person's email address through `loginMailbox`
  (`packages/auth/login-mailbox.ts`), and SQL through
  `private.login_confirmed_email` or `private.login_current_email`. When the
  mailbox cannot be read the request fails.
- Deleting a donor login at the auth server deletes its row and with it the
  mailbox.

Whoever reads a mailbox can sign in at every organization that writes to it. A
donor login separates the accounts, not the mailbox. Donor accounts opened before
the zone keep the login that several organizations may share until they are
moved.

## Erasure and account closure (AL-2683)

`public.close_account` locks the signed-in profile by user ID and ends only
that login's links and memberships. It takes the organization IDs from those
links, active memberships and monthly checkouts attributed to that login.
`public.retry_identity_stops` reads the closed profile by user ID and gets the
organization from the intake contact joined to its recurring group. It never
uses an email or the profile's tenant to choose a pending subscription.
`private.is_logins_gift` checks all of the
person's logins before treating a gift as shared with somebody else.

`private.erase_person` starts from one organization's Party. It reads the
linked profiles by user ID. `private.refuse_erased_person` prevents new links
to erased records. `private.owe_images` uses the bucket named `profiles` and
the organization ID in each object name. None of these operations uses
`profiles.tenant_id` as authority.

Four functions of the outside journal also read `public.account_links` by user
ID. `private.outside_journal_record_identity` uses it to tell a donor account move
from ended access. `private.outside_journal_has_donor_account` and
`private.outside_journal_end_donor_account` check and end the donor account of one
organization when a restore is replayed. `private.outside_journal_apply_identity`
checks whether a closed login still has an unapplied `account_moved` replay for
the recorded organization and reads that profile by user ID to see whether the
login was closed. Each takes the organization from the decision, never from the
profile, and only `postgres` may run them.

## History: the person anchor

Owner: #2256 (#506 slice c). Migration:
`supabase/migrations/20261025110000_person_anchor.sql`.
Rollback: `supabase/migrations/rollback_20261025110000_person_anchor.sql`.

This slice reserves two structural seams for the Phase 9 party spine (#570) and
proves one existing seam. Everything it adds is **inert**: nothing reads or
writes `public.persons` or `person_id` in Phase 4.

## The anchor: `public.persons`

| Column       | Type          | Rule                       |
| ------------ | ------------- | -------------------------- |
| `tenant_id`  | `uuid`        | NOT NULL, FK `tenants(id)` |
| `id`         | `uuid`        | NOT NULL                   |
| `created_at` | `timestamptz` | NOT NULL, default `now()`  |

- Primary key `(tenant_id, id)`, so every reference to a person carries its
  tenant.
- Row level security is enabled and forced. The one policy,
  `persons_staff_select`, lets `authenticated` SELECT rows only through
  `authz.has_staff_membership(tenant_id, NULL)`: active staff of that tenant.
  Inactive staff, other tenants' staff and non-members see zero rows.
- Grants: `REVOKE ALL ... FROM PUBLIC, anon, authenticated` runs first (hosted
  Supabase gives new public tables default grants), then `authenticated` gets
  SELECT only and `service_role` gets ALL. `anon` and `PUBLIC` have no
  privilege, so an `anon` SELECT fails with 42501. A staff INSERT, UPDATE or
  DELETE also fails with 42501. The table is in no publication and is not an
  entry in `docs/security/rls-deny-by-default-exceptions.json`.
- The table ships empty. Re-running the migration restores these grants even
  after a hosted-style `GRANT ALL` to `anon`, `authenticated` or `PUBLIC`.

## The seams: `missionaries.person_id` and `profiles.person_id`

Both are nullable `uuid` with no default. `donors` gets **no** `person_id`, and
no `party_id` or `party_type` exists anywhere (Phase 9, #570).

Each seam has two constraints (Q17: composite through the tenant column):

| Table          | Constraint                                  | Definition                                                              |
| -------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `missionaries` | `missionaries_person_same_tenant_fk`        | `FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id)` |
| `missionaries` | `missionaries_person_requires_tenant_check` | `CHECK (person_id IS NULL OR tenant_id IS NOT NULL)`                    |
| `profiles`     | `profiles_person_same_tenant_fk`            | `FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id)` |
| `profiles`     | `profiles_person_requires_tenant_check`     | `CHECK (person_id IS NULL OR tenant_id IS NOT NULL)`                    |

- The FK on `(tenant_id, person_id)` means a row can only point at a person in
  its own tenant. A cross-tenant reference fails with 23503.
- The FK is `MATCH SIMPLE`, so it is skipped when `tenant_id` is NULL. The CHECK
  closes that gap: setting `person_id` on a tenant-less row fails with 23514.
- **Re-homing:** a linked row can't move tenant. Changing `tenant_id` on a
  profile or missionary whose `person_id` is set fails with 23503; clear
  `person_id` first. A referenced person can't be deleted (23503); an
  unreferenced one can.
- For `profiles`, the FK goes through `tenant_id`, which stays a nullable hint
  (below). It constrains which person a profile may name. It never grants
  access.
- No index on `(tenant_id, person_id)` (OQ5): nothing queries it until Phase 9.

### Inert rules

Until a later spec activates the seams:

1. No code under `apps/`, `packages/`, `scripts/`, `tooling/` or
   `supabase/functions` names `persons` or `person_id` (the census verifier
   excepted). No seed or migration INSERT, UPDATE or COPY on `missionaries`
   sets `person_id`.
2. No database function names `person_id`, and `missionaries` has no rule.
3. `anon` and `authenticated` have no INSERT or UPDATE privilege on
   `missionaries.person_id`.
4. The two write sites of `.from("missionaries")`
   (`packages/api/src/admin/member-care/mutations.ts` and
   `packages/api/src/profile/index.ts`) never put `person_id` in a payload. If
   that list changes, see #2268.
5. `packages/database/types/database.ts` is not regenerated: no typed client
   can select the seams.

### Field policies

`missionaries.person_id` and `profiles.person_id` are census supplement v3
(`docs/security/field-policies/repository-supplement-v3-person-anchor.json`),
category `security` (Q11). Their ten `field_policies` rows are `(F,F,F)` on all
five surfaces (OQ6). The census now expects 176 candidate columns and 880 rows.

## Build-verify finding: `profiles.tenant_id`

**Applied state.** `profiles.tenant_id` is a nullable `uuid` with one FK to
`tenants(id)`. It is not NOT NULL, and this slice doesn't change it.

**Plan.** The parent spec treats `profiles.tenant_id` as a home/UI hint only,
non-authoritative for authorization, with no policy, resolver or tenant guard
reading it for authz.

**Finding: the repository contradicts the plan.** It is read as a tenant input
today. Per spec In 3, this is escalated in the PR and tracked in #2267; this
slice changes no behavior.

**Since the second release of WP2b (AL-2675,
`20261119135300_request_tenant_policies.sql`), no RLS policy reads
`profiles.tenant_id`.** The staff profile read is dropped (plan 5.1), and the
four Storage policies below test a live membership in the path's tenant
(`authz.caller_tenant_ids()`). The #2256 real-stack suite now expects an empty
policy reader set; the function readers below are unchanged. The policy rows
below record the set as #2256 froze it, not current authorization:

- RLS policies:
  - `public.profiles` `profiles staff tenant select`. Staff of the profile's
    `tenant_id` may read the profile row.
  - `storage.objects` `profiles owner folder insert` and
    `profiles owner folder update`, added by #2406. Each binds the object's
    tenant folder segment to the caller's own `profiles.tenant_id`, looked up
    by `user_id = auth.uid()`. Each fails closed when the caller has no
    profile, or has a NULL tenant and isn't a `super_admin`. The `super_admin`
    demo fallback mirrors `getAuthContext` and is tracked in #2267; if #2267
    removes or moves it, these two policies change in the same PR.
  - `storage.objects` `editor images owner folder insert` and
    `editor images owner folder update`, added by #2407 (PR a). Each binds the
    object's tenant folder segment (`editor/{tenant}/...`) to the caller's own
    `profiles.tenant_id`, looked up by `user_id = auth.uid()`. Each fails
    closed when the caller has no profile, or has a NULL tenant and isn't a
    `super_admin`. The `super_admin` demo fallback mirrors `getAuthContext`
    and is tracked in #2267; if #2267 removes or moves it, these two policies
    change in the same PR.
- Functions (SECURITY DEFINER unless marked INVOKER). Most bound an actor or
  referenced profile to a tenant by requiring `profiles.tenant_id` to match.
  Since council round 2 on WP2a (R1), the five that check an actor the
  application hands them test a live membership in the tenant instead, as the
  application does. WP2c replaced the remaining profile-role branches with
  the operator-list and tenant-membership checks listed below
  (`20261119135600_wp2c_eve_actor_checks_operator_list.sql`). They still name profiles beside
  `authz.memberships.tenant_id`, so the lexical scan keeps them.
  Since AL-2675 (WP2a, NR-49) `enforce_contribution_operation_tenant_refs` and
  `enforce_contribution_notification_tenant_refs` test a live membership in the
  row's tenant instead (`private.profile_in_tenant`) and are no longer readers;
  `tenant_member_directory` reads profiles beside `authz.memberships.tenant_id`
  and appears in the lexical scan, though it never reads the profile's tenant.
  Since the WP2a sweep the scan covers the `private` schema too, and two more
  functions appear in it on the same terms: `tenant_member_profiles`, the
  service-key reader of a tenant's members, and `private.profile_in_tenant`
  (INVOKER):
  - `tenant_member_directory`: display names for the member directory.
  - `tenant_member_profiles` (INVOKER since council round 1 on WP2a): a
    tenant's memberships joined to profiles, for service-key server code
    (AL-2675 sweep, NR-68).
  - `profile_in_tenant` (`private`, INVOKER): whether a profile's login holds
    a live membership in a tenant.
  - `selected_missionary` (`authz`, INVOKER; AL-2675, the handler-authority
    package of WP2): whether the selected membership row is a live missionary
    row of the selected tenant and belongs to the profile's login. It compares
    the membership's tenant and reads no profile's tenant; its only caller is
    the service role.
  - `workspace_assignment` (`authz`, INVOKER; AL-2678, WP5 rest part C): the
    worker row a selected missionary membership reaches through its login's
    account link and that link's Party, only when that row's login is the
    membership's and the login holds no other worker row there. It reads no
    profile's tenant; retired in application code by AL-2677 WP4b Wave 2A
    (replaced by the caller-token `missionary_own_workspace_record` /
    `update_own_profile` / `tenant_guard` missionary workspace path) and
    scheduled for contract drop in WP5 once Wave 2A is live.
  - `assert_eve_retention_actor`: dropped by the Eve human commands, A
    (AL-2681, `20261224010000`), with the four retention functions that
    called it. Their human commands open with
    `tenant_guard.begin_human_command` and `eve.manage`, read the caller's
    selected assignment and no profile's tenant. Since AL-2910
    (`20270145010000`) they open with
    `tenant_guard.begin_eve_operator_command` instead, which admits only a
    verified platform operator on an aal2 session who holds the
    administrator flag, and no bundle holds `eve.manage`.
  - `assert_eve_admin_memory_owner`: a live row in the tenant since R1.
  - `validate_eve_notification_recipient`: since AL-2910
    (`20270312004000`) it asks `eve_notification_recipient_eligible` below
    and names no profile, so it leaves the set.
  - `eve_notification_recipient_eligible`: added by the Eve human
    commands, B (AL-2681, `20261224020000`): a live administrator of the
    tenant (a staff row with the flag) who has an email, and since AL-2910 whose
    login is on the platform operator list. Since `20270318010000`
    (AL-2671) the email is the login's current address, not the profile's
    copy. The recipient
    command, the trigger above and the notification worker's read ask it; it
    names profiles beside the membership's `tenant_id` and reads no
    profile's tenant.
  - `assert_eve_launch_profile`: a live row of the role's kind since R1;
    since WP2c the `super_admin` actor is a platform operator (the operator
    list) with a live row in the tenant.
  - `assert_eve_policy_actor_tenant`: a live row in the tenant since R1;
    WP2c removed the branch that passed a `super_admin` profile with no
    tenant.
  - `has_eve_policy_permission`: checks the profile's login against the
    operator list, or checks an active permission grant in the requested
    tenant. The lexical scan matches the grant's `tenant_id`; the function
    does not read `profiles.tenant_id`.
  - `enforce_eve_policy_permission_tenant` (INVOKER): since WP2c, live
    rows of the grantee and the granter in the tenant, checked again when
    either changes, the grant is reactivated, or its permission changes;
    no application code writes its table.
  - `enforce_eve_ai_settings_grant_tenant` (INVOKER): since WP2c, a live row
    of the grantee in the tenant, checked again when the grantee or tenant
    changes or the grant is reactivated; no application code writes its table.
  - `atomic_update_profile_with_audit` (INVOKER): the profile's login holds a
    live row in the tenant since R1.
  - `set_donor_avatar` and `attach_backfilled_donor_avatar` (AL-2678 Media
    Purge PR 2a, `20270129010000`): tenant-context donor avatar custody RPCs
    that look up the caller's profile row solely by `user_id`/`id` to clear
    legacy `profiles.avatar_url` when no other tenant's donor row still relies
    on it; both take authority from `p_tenant_id` / `authz.request_assignment()`
    / `account_links` and never read `profiles.tenant_id` (proven by
    `profilesTenantIdReads(...)` in `issue-2256`).
  - `support_member_names` (AL-2677 WP4b PR 2, `20270135010000`): caller-token
    `STABLE SECURITY DEFINER` reader of `profiles` names (`first_name`,
    `last_name`) for Support ticket assignees (including revoked members,
    NR-68); selects only `p.id`, `p.first_name`, and `p.last_name` and scopes
    membership strictly through `authz.memberships.tenant_id`, never reading
    `profiles.tenant_id` (checked lexically for qualified `profiles.tenant_id`
    references by `profilesTenantIdReads(...)` in `issue-2256`, which is not an
    exhaustive proof against unqualified references).
  - `posted_gift_change_history` (AL-2671 R30c, `20270329010000`; DEFINER, in
    `private`): a posted gift's change history, run only by `tenant_guard`
    through `read_contribution_change_approvals` for finance and tenant
    administrators. It names a correction's author from `profiles.first_name`
    and `last_name` by `user_id`, only when `authz.memberships` holds a row of
    that login in the tenant, and never reads `profiles.tenant_id` (checked by
    the same lexical probe in `issue-2256`).
  - `worker_known_names` (`private`; AL-2671, `20270326010000`): the names
    Core holds for the workers it is asked about, read by the publish check
    and by the alias rule. It reaches a profile through the Party's account
    link in the tenant it is given, by the link's login, reads the profile's
    names only and never reads `profiles.tenant_id`; only its owner may
    execute it.
  - `crm_note_author_names` (`private`; AL-2671, `20270357366584`):
    `STABLE SECURITY INVOKER` rule that names the profiles it is given as
    authors of CRM notes of the tenant it is given; only its owner may execute
    it. It finds their own records through `account_links.tenant_id`, reads a
    profile's names by `id` and never reads `profiles.tenant_id` (checked by
    the same lexical probe in `issue-2256`). Two caller-token `SECURITY
    DEFINER` readers call it with the tenant from `authz.current_tenant_id()`,
    and answer only where `authz.staff_read()` holds:
    `authz.crm_note_author_names()`, for the authors of the notes the caller
    can read (only tenant administrators qualify through a restricted note),
    and `public.staff_donor_activities`, for the authors of the notes it
    returns.
  - `transfer_donor_rights` (`private`; AL-2671, `20270357366801`): `SECURITY
    DEFINER` step of the operator's move of a donor account to a login of its
    own; only its owner may execute it. It copies a donor's names, telephone
    and picture from one profile to an empty one, both found by `id`, and
    never reads `profiles.tenant_id` (checked by the same lexical probe in
    `issue-2256`).
  - `donor_own_donations`, `update_donor_portal_profile`, and
    `update_own_profile` (AL-2677 WP4b Wave 2A, `20270138010000`): caller-token
    `SECURITY DEFINER` portal reader/commands that look up or update the
    caller's own `public.profiles` row solely by `user_id`/`id`, taking tenant
    and assignment authority from `authz.request_assignment()` / `p_tenant_id` /
    `authz.memberships` / `account_links` and never reading `profiles.tenant_id`
    (checked lexically for covered qualified `profiles.tenant_id` references by
    `profilesTenantIdReads(...)` in `issue-2256`, which is not an exhaustive
    proof against unqualified references).
  - `atomic_update_user_role_with_audit`: dropped by WP2c (AL-2675) with
    GraphQL `updateUserRole`. The role-change and revoke commands that
    replace it (`tenant_guard.change_membership_role`,
    `tenant_guard.revoke_membership`) write the membership and read no
    profile.
  - `set_eve_retention_hold`: left the set with the retention lane
    (AL-2681, `20261223010000`): a run-summary hold finds the summary
    through the summary's own organization and reads no profile.
  - `derive_eve_run_summary_tenant` (DEFINER, in `private`): the trigger
    that gives a run summary its initiator's organization since the
    retention lane (AL-2681), which dropped `expire_eve_retention_records`.
    Rewritten by AL-2677 (WP4b Wave 2B, `20270137010000_wp4b_wave2b_eve.sql`)
    to resolve `profiles.user_id` by `profiles.id` and derive the
    organization from an active row in `authz.memberships` (`m.tenant_id`),
    never reading `profiles.tenant_id` (proven by `profilesTenantIdReads(...)`
    in `issue-2256`).
  - `handle_new_user`: the writer. Since AL-2675 it gives the new login a
    donor membership (WP2 "Interim rules"), and since council round 1 on WP2a
    (F3) it writes that membership's tenant to the profile's tenant column
    too, because the release already running reads it there (plan 7.4). The
    column grants nothing under WP2a; the migration that drops it (WP5) ends
    the write. AL-2678 WP5-Expand (`20270143010000`) ended it first: the
    function writes the new login's identity and display columns only, names
    neither `tenant_id` nor `role`, and has left the reader set; criterion
    6 of `issue-2256` proves both by name.
  - `authz.post_comment_author_names` (called by `public.post_comment_authors` from WP7 2a, by `public.post_comments_for_reader` alone since AL-2671): the commenters' display names and
    avatars of a published, approved update. The helper checks the caller’s request tenant and the update’s audience before returning any identity. It names profiles beside `posts.tenant_id` and
    `authz.memberships.tenant_id`, so the lexical scan keeps it, and reads no
    profile's tenant. Since AL-2678 (WP5 part 2-r2a) it also reads the
    commenter's Parties in every organization, and since WP5-Expand
    (`20270143010000`) by `account_links` alone, never
    `missionaries.profile_id` or `donors.profile_id`: a commenter linked to a
    restricted or high-risk Party in any organization, or a worker with no
    sole row in the post's organization, or one whose worker Party another
    login also links, has no photo and is named only by an
    alias or not at all.
  - `member_care_directory_rows` (AL-2677, WP4b part 1; W4b-R4; updated by WP4b
    PR 1, `20270134010000`, and by AL-2671 FR-38, `20270261020000`, and FR-35,
    `20270357290000`): the
    Member Care directory and detail reader, gated on active tenant scope and
    `care.access`. It resolves linked logins through `public.account_links`
    joined to `public.profiles` on `user_id` (no longer joining
    `missionaries.profile_id`) and filters only `missionaries.tenant_id` and
    `account_links.tenant_id`, never `profiles.tenant_id`; the lexical scan
    keeps it. The login gives the photo only. A standard or sensitive worker is
    named by the Party's `display_name`; any other worker has no `full_name` and
    is named through `private.worker_public_name_for`, because `care.access` is
    not Security Clearance (Phase 10 PRD A7). `first_name` and `last_name` are
    always `NULL`.
  - `admin_missionary_directory_rows` (AL-2677, WP4b PR 1, `20270134010000`;
    W4b-R22, W4b-R23; updated by AL-2671 FR-35, `20270357290000`): the 7-column
    non-care staff directory reader, gated on
    `authz.current_tenant_id()` and `authz.staff_read()`. It resolves linked
    logins through `public.account_links` joined to `public.profiles` on
    `user_id` for `has_profile` only, names a worker from the Party as the
    Member Care reader does, and never reads `profiles.tenant_id`; the
    lexical scan matches `profiles` beside `missionaries.tenant_id` and
    `account_links.tenant_id`, proven by `profilesTenantIdReads(...)` in
    `issue-2256`.
  - `admin_comment_authors` (AL-2677, WP4b Wave 3,
    `20270144010000_wp4b_wave3_settings_ops.sql`): the moderation list's
    commenter names and avatars (an avatar that is a private `/api/media/`
    custody path comes back `NULL`, as the route strips it), a caller-token
    `STABLE SECURITY DEFINER` reader gated on `authz.current_tenant_id()` and
    `authz.staff_read()`. It takes at most 150 user ids, joins
    `public.profiles` to `authz.memberships` on `user_id` and filters only
    `m.tenant_id`, never `profiles.tenant_id`; the lexical scan keeps it, and
    `profilesTenantIdReads(...)` in `issue-2256` proves it reads no profile's
    tenant.
- App code that uses `profile.tenant_id` to pick or check the tenant: none.
  AL-2675 moved `packages/auth/context.ts`, `packages/auth/resolve-user-role.ts`
  and `apps/admin/src/cms/auth/supabase-strategy.ts` to the caller's
  membership, and the WP2a sweep moved the last three readers:
  `packages/api/src/eve/admin-memory/route.ts` tests the caller's live
  membership in the request's tenant, `packages/api/src/posts/reaction-route-handlers.ts`
  takes the tenant of the request's resolved assignment, and
  `packages/ui/hooks/retained-draft.tsx` scopes drafts by the page's tenant.
- App code that filters `profiles` by tenant or role: none. The WP2a sweep
  moved every such query to membership, because a profile holds one tenant
  at most and a person may hold memberships in two (NR-68). Server code that
  needs a tenant's members, approvers, notification recipients, or the
  authors and assignees it shows reads `tenant_member_profiles` with the
  service key; Mission Control's users list reads the member directory
  (`tenant_member_directory`) on the caller's own token, which checks the
  caller's staff row and returns named columns only (council round 1 on
  WP2a, F8). The reader manifest's filter half
  (criterion 6b) fails on any query filter of the profile's tenant or role,
  the generic tenant-row helper's call included.

In `packages/ui/hooks/retained-draft.tsx`, `SessionRetainedDraftProvider`
scopes in-memory drafts by the user ID, the profile ID and the page's tenant,
which is the document scope every signed-in surface fixes from the request's
resolved assignment: the tenant in the page address, or the donor portal's
one donor row (AL-2675). Without a fixed scope for this user the store is
unowned, and an owner change remounts and clears it. This client-side memory boundary grants
no permissions; route/API policies retain access authority. Future readers of
the profile's tenant must be added to the pinned list and to this doc.

## Asym merge-candidate pairs: `donor_merge_candidates`

`public.donor_merge_candidates`
(`supabase/migrations/20260704140000_donor_matching_merge_candidates.sql`) is
the Asym donor-pair store (Q8, clash 3). This slice changes no schema there.

- Its composite FKs `donor_merge_candidates_existing_donor_same_tenant_fk` and
  `donor_merge_candidates_incoming_donor_same_tenant_fk` point
  `(tenant_id, existing_donor_id)` and `(tenant_id, incoming_donor_id)` at
  `donors (tenant_id, id)`. A pair across tenants fails with 23503.
- A new pair starts `status = 'open'`, and no trigger moves it; nothing
  auto-merges. Merge execution is #512, dedupe scans are #513.
- The legacy `crm_merge_candidates` (Twenty era) was left untouched here
  (ADR-0001). WP4a's second part (AL-2677) dropped it once CRM detail read
  `donor_merge_candidates` (`20261121030001_drop_crm_merge_candidates.sql`).

## Rollback and order

`rollback_20261025110000_person_anchor.sql` deletes the ten `person_id`
`field_policies` rows, drops the four seam constraints, drops both `person_id`
columns, then drops `persons`, in that order and without CASCADE. It removes
nothing else; #2254's `normalize_email` and donor keys survive. Run it before
#2254's rollback. The migration runner skips `rollback_` files. Once a later
phase writes persons, rolling back deletes them. After rollback then
re-apply on a persistent database, `person_id` lands at ordinals 23
(`missionaries`) and 15 (`profiles`) instead of 22 and 14 (PostgreSQL doesn't
reuse a dropped column's attnum), so the census v3 `local_catalog` check fails
on that database; CI always migrates a fresh one, so nothing changes in CI.

## Deploy: lock timeout

`ADD COLUMN` and the `CHECK … NOT VALID` adds take ACCESS EXCLUSIVE on
`missionaries` and `profiles`. The FK adds take SHARE ROW EXCLUSIVE on the
altered table and on `persons`, and on a first apply the `persons` FK takes it
on `tenants`. Every lock is held until COMMIT, so through the VALIDATE scans;
adding NOT VALID and then validating in the same transaction doesn't shorten
the hold. Both tables are small, so the hold is brief in practice.
`SET LOCAL lock_timeout = '5s'` bounds only the wait to acquire each lock. On
SQLSTATE 55P03 nothing is applied: re-run in a quiet window.

Re-running the file on a live database takes `persons` before `missionaries`,
so it can fail with SQLSTATE 40P01 (deadlock) against concurrent writes. The
transaction is atomic, so nothing is applied; re-run it in a quiet window.

## Dropped in WP5 (AL-2678)

`20261125050300_drop_persons_scaffold.sql` drops `public.persons`,
`missionaries.person_id`, `profiles.person_id`, their four constraints and
their ten field-policy rows, after a preflight that refuses, with counts only,
when any of them holds a value. `public.parties`, `donors.party_id` and
`missionaries.party_id` take their place (plan section 12, WP5). The suites of
issue 2256 prove the absence and the replacement.

### Repointed by WP5-Expand for the Release 12 drop

`20270143010000_wp5_expand_repoint_legacy_columns.sql` moves every live
function and trigger off `profiles.role`, `profiles.tenant_id`,
`donors.profile_id` and `missionaries.profile_id`: a login's worker or donor
is the Party its account link names, never a copy on the row, and a worker
row answers for a login only while that login is its Party's sole account link
(`account_links` allows several logins per Party). The assignment resolver, the
own-ministry and Add Partner commands, the ministry-update commands and
`linkedLoginsByParty` in `packages/api` all apply that rule. The worker names
staff see in CRM and contribution readers do not use a login: they come from the
worker's Party through `staffWorkerName`, which shows only the alias of a
restricted or high-risk worker. `member_care_directory_rows`,
`admin_missionary_directory_rows` and `crm_relationships_page` keep the same
rule in SQL (`20270357290000`). For CRM commitments the reader also follows
`donors.party_id` and checks visibility through merges before showing a
giver’s name or contact details (`20270357366776`). `authenticated` gains a column grant on
`missionaries.party_id`, the key the invoker reader `crm_relationships_page`
follows to the Party; row security still decides which rows a caller sees. No trigger column
list names `missionaries.profile_id`, so Release 12 drops the four columns
without CASCADE. `wp5-expand-drop-readiness` in `issue-2678` drops them in a
rolled-back transaction and runs a new login, a restricted worker's post,
`donor_is_restricted_party`, a signed-in gift and a worker invitation on the
result; `bun run verify:wp5-column-references` keeps application code, scripts
and the seed off them outside its Release 12 retirement list. Wave 2A's 15
retired service_role-only functions and the GraphQL-only
`atomic_update_missionary_with_audit` still name the columns and are dropped
with them.

### WP5-Expand legacy login census

WP8b's catch-up (`20261201030000_wp8b_contract.sql`) gave most legacy logins
their account link, but it skipped these rows: a login that was deleted or
whose email was unconfirmed, a login that names two Parties in one
organization, a login or a Party that already had a link, and a Party that two
logins name. After
WP5-Expand a donor or worker row that still names a login in `profile_id`, with
no account link from that login to the row's Party, has lost that login: every
reader and every refusal that used the legacy owner as a second key (the
claim's "another login owns this donor", the signed-in gift's owner check,
`invite_worker`'s "already has a login", withheld names, comment redaction,
`donor_is_restricted_party`, the consent opt-out found through the login) now
ignores it. A confirmed login with that donor's address could then claim the
donor.

The migration therefore opens with a preflight. Inside its one transaction and
before the first function is replaced it counts, with counts only:

```sql
-- Donor and worker rows whose legacy login has no account link to their Party.
SELECT 'donors' AS rows, count(*)
  FROM public.donors AS d
 WHERE d.profile_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.account_links AS al
      WHERE al.tenant_id = d.tenant_id
        AND al.user_id = d.profile_id
        AND al.party_id = d.party_id)
UNION ALL
SELECT 'missionaries', count(*)
  FROM public.missionaries AS m
 WHERE m.profile_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.account_links AS al
      WHERE al.tenant_id = m.tenant_id
        AND al.user_id = m.profile_id
        AND al.party_id = m.party_id)
UNION ALL
-- Worker rows whose Party more than one login links.
SELECT 'shared worker Parties', count(*)
  FROM public.missionaries AS m
 WHERE (SELECT count(*) FROM public.account_links AS al
         WHERE al.tenant_id = m.tenant_id
           AND al.party_id = m.party_id) > 1;
```

If any count is above zero, the migration raises SQLSTATE `55000` with the
three counts and rolls back. Earlier committed migrations stay applied, and
app promotion does not start. Run the same query read-only on the target
database before the release and proceed at zero.
To list the rows instead of counting them, select `tenant_id`, `id`,
`party_id` and `profile_id` with the same conditions.

What each leftover row means, and the two honest ways out:

- **A donor row whose `profile_id` login has no link to its Party.** The login
  either belongs to that donor and was never linked (an unconfirmed email at
  the catch-up, or a login that also named another Party), or the column is
  stale (the person later claimed or was linked to another Party). Staff
  decide which, and an operator carries the decision out through the
  `service_role` path: no staff screen makes an account link, and
  `service_role` is the only role a connection can write `account_links` as
  (`20261125050100_parties_account_links_and_own_rows.sql`; the claim and the
  invitation acceptance write their own links through the `NOLOGIN`
  `tenant_guard` owner). Linking the login to the donor's Party
  (`linked_via = 'profile_backfill'`) is possible only when the login holds no
  other link in that organization and no other login links that Party. The
  schema refuses only the first (one link per login in an organization); it
  accepts several logins on one Party, so the second is a check the operator
  runs by hand. Both link writers lock the Party row before they look, so the
  operator does the same, in the transaction that inserts the link:

  ```sql
  BEGIN;
  SELECT 1 FROM public.parties
   WHERE tenant_id = '<tenant_id>' AND id = '<party_id>'
     FOR UPDATE;
  -- Both counts must be zero; otherwise ROLLBACK and clear the column instead.
  SELECT
    (SELECT count(*) FROM public.account_links
      WHERE tenant_id = '<tenant_id>' AND user_id = '<profile_id>') AS login_links,
    (SELECT count(*) FROM public.account_links
      WHERE tenant_id = '<tenant_id>' AND party_id = '<party_id>') AS party_links;
  INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
  VALUES ('<tenant_id>', '<profile_id>', '<party_id>', 'profile_backfill');
  COMMIT;
  ```

  When either count is above zero, or when the login must not reach the
  record, the operator clears the legacy column on purpose instead.

- **A worker row whose `profile_id` login has no link to its Party.** The same
  two choices, carried out the same way: an operator links the login to the
  worker's Party through the `service_role` path, in a transaction that locks
  the Party row and inserts only when both counts above are zero; when either
  count is above zero, or the login must not reach the worker, the operator
  clears the column instead. Clearing removes only the legacy association: an
  account link the worker's Party already has stays, and the worker has no
  login unless its Party has exactly one account link. A Party with no link
  gains one when a worker invitation to it is accepted, or when a donor on the
  same Party completes an account claim.
- **A worker row whose Party more than one login links.** This state cannot be
  made through the product: neither link writer adds a second login to a Party
  that already has one (the claim refuses a Party with any link; the invitation
  acceptance refuses a Party linked to another login, and a link to the same
  login stays as it is); only direct SQL makes it. After worker-key derivation
  ends (`20270176010000_wp5_worker_keys_expand.sql`, AL-2678 / AL-2671), stored
  `ministry_assignment_id` keys stay on the worker across link changes, readers
  answer by link (matching the ledger tables), and commands refuse both logins
  (`worker_record_not_set_up`) while more than one link points at the worker's
  Party. The way out is a staff decision on which login keeps the link; the
  other link is removed.

There is no automatic linking: the catch-up skipped these rows because the
answer is not safe to guess.
