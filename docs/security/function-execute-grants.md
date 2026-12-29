# Function EXECUTE grants (#2270)

`supabase/migrations/20261024163000_authz_definer_execute_lockdown.sql` gives
the `authz` SECURITY DEFINER helpers and `public.current_user_memberships` an
explicit EXECUTE grant list. A SECURITY DEFINER function runs as its owner and
reads past RLS, so who may call it is the whole boundary.

New pull requests record function additions, replacements and drops in [work-package fragments](function-execute-grants/README.md). Update an existing row in the Contract table when its standing grants change. The historical sections below retain the earlier migration records.

## Why `REVOKE … FROM PUBLIC` is not enough

CI keeps two different local controls. The plain PG17 `migrate` database checks that the application does not depend on implicit hosted grants; it is not privilege-identical to hosted Supabase. The stage-1 privilege acceptance suite in that job and the release fingerprint replay separately start with `scripts/sql/hosted-default-privileges.sql`. On a disposable replay after WP4a's export migration, plain defaults granted `service_role` SELECT on future public tables only; hosted-style defaults still granted it all table and sequence privileges and function EXECUTE. The field census and tenant catalog passed with the hosted defaults. Keep both initial states rather than replacing the plain control. Do not infer least privilege for `service_role` from either gate. The 21 November 2026 ruling (D-111) retains service_role's default table, sequence and function privileges until WP4 exit, except TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on relations in `public` and CREATE on schema `authz`: the 26 November 2026 ruling on #2832 amends D-111 for those only, and `20261126190000_wp8a2_service_role_privileges.sql` (issue 2841) revokes them, from the default privileges of `postgres` in `public` too, so that `TRUNCATE` and trigger DDL cannot step around the seals of the line-based money rows. The tenant catalog gate keeps them closed. SELECT, INSERT, UPDATE, DELETE, the sequence privileges and EXECUTE stay as D-111 ruled (but for `service_role`'s INSERT and UPDATE on `public.parties`, narrowed to named columns by `20261126180000`, and its DELETE on that table, revoked by `20270357366617`, below, and its INSERT, UPDATE and DELETE on `public.email_suppressions` and `public.email_events`, revoked by `20261218010100` so that a suppression and an event row are written only by `public.mail_delivery_apply_event`, run as its owner, in the organization of the delivery record, and its DELETE on six tables of permanent money records, revoked by `20270268112000` (issue 3569), and the writes that the migrations creating `public.contribution_refund_attempts`, `public.eve_model_policies`, `public.eve_model_budget_overrides` and the three `public.eve_shared_context_*` tables never granted it, revoked by `20270357366402` (AL-2671)), and WP4 exit revisits them with a grant inventory of the remaining service and worker callers.

Postgres grants EXECUTE on a new function to `PUBLIC`. Hosted Supabase goes
further: the `postgres` role has default privileges that grant EXECUTE on new
`public` functions to `anon`, `authenticated` and `service_role` **by name**.
`REVOKE ALL … FROM PUBLIC` removes only the `PUBLIC` entry and leaves those
named grants in place. A local or CI database built from the migrations has no
such defaults, so a test there passes while the hosted database stays open.

- `20260802041500_current_user_memberships_rpc.sql` revoked only `PUBLIC`, so
  on hosted databases `anon` and `service_role` could call
  `current_user_memberships`. With a plain anon key it returned 0 rows, because
  `auth.uid()` is NULL; its safety rested on that alone.
- `20260226113000_authz_memberships_foundation.sql` never revoked `PUBLIC` from
  the `authz` helpers. Only `anon`'s missing USAGE on schema `authz` kept it out;
  a later `GRANT USAGE ON SCHEMA authz TO anon` would have opened all three.

The fix is to revoke `PUBLIC` **and** `anon` (and any other role that should
not call the function) by name, then grant the exact list.

Since `20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql` a
function that `postgres` or `tenant_guard` creates, in any schema, no longer
starts with EXECUTE for `PUBLIC`. That is a second line of defence, not the
rule. It covers no other creating role, no grant by name, and no function that
already exists. The earlier `ALTER DEFAULT PRIVILEGES IN SCHEMA … REVOKE …
FROM PUBLIC` statements in the chain never had an effect, because a default for
one schema can only add privileges to the default for every schema. So each
migration still names its revokes and grants.

## Contract

After the migration, on any database whatever its default privileges:

| Function                                                                | Security | EXECUTE grantees (exact)                                            |
| ----------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `public.current_user_memberships(uuid)`                                 | DEFINER  | `postgres` (owner), `authenticated`                                 |
| `public.current_user_organizations()`                                   | DEFINER  | `postgres` (owner), `authenticated`                                 |
| `public.post_comment_authors(uuid)` (INVOKER since WP7 pull request 2a) | INVOKER  | `postgres` (owner), `authenticated`                                 |
| `authz.has_membership(uuid, authz.membership_role[])`                   | DEFINER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.has_staff_membership(uuid, authz.staff_role[])`                  | DEFINER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |

- No row has a `PUBLIC` or an `anon` entry.
- `authz.is_super_admin()`, a DEFINER with the same grants as the membership
  helpers but `tenant_guard`, was dropped by WP2c's rest (AL-2675,
  `20261127040000_wp2c_rest_no_super_admin.sql`) with the last policy branch
  that called it. The staff-wide reads call `authz.staff_read()` instead, a
  SECURITY INVOKER with EXECUTE for `postgres` (owner), `authenticated` and
  `service_role`, none for `PUBLIC` or `anon`.
- `tenant_guard` gained EXECUTE on the two membership helpers in AL-2674
  (`20261117034638_command_lane_human_entry_points.sql`), for the human-command
  preamble. Its other grants are listed in `docs/security/tenant-guard.md`,
  "Command lane".
- `service_role` has no EXECUTE on `current_user_memberships`; for
  `service_role` `auth.uid()` is NULL. Since AL-2675 the application resolves
  through `public.current_user_assignments()` instead (the principal resolver
  in `packages/auth/principal`), and both functions return the
  tenant-administrator flag. AL-2675 drops and recreates both (their result
  types changed) with the same grants.
- `public.current_user_organizations()` (AL-2675,
  `20261119135100_current_user_organizations.sql`) names the organization
  chooser's organizations: the id and name of each tenant in which the session
  caller holds a live membership row, and nothing else. Signed-in users have
  no privilege on `public.tenants`, so it runs as its owner. Its migration
  revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name and
  grants `authenticated` alone; for `service_role` and `anon`, `auth.uid()`
  is NULL. `tests/unit/acceptance/issue-2675/organization-names.realstack.acceptance.test.ts`
  checks who sees which name and the grantee set, also after simulating the
  hosted defaults.
- `public.post_comment_authors(uuid)` (AL-2675, JB11,
  `20261119135200_post_comment_authors.sql`) gives one row for each person
  who commented on a published public post: the display name (NULL when blank)
  and the avatar, only to a caller with a live membership in the post's
  organization, and NULL to anyone else. It runs as its owner because those
  profiles are not the caller's. Its migration revokes `PUBLIC`, `anon`,
  `authenticated` and `service_role` by name and grants `authenticated`
  alone. `tests/unit/acceptance/issue-2675/post-comment-authors.realstack.acceptance.test.ts`
  checks who sees which name and the grantee set. Since AL-2678 (WP5 part
  2-r2a, `20261126050000_wp5_2r2a_comment_authors.sql`, grants unchanged) a
  worker is named only by the post's organization's public name, and a
  commenter linked to a restricted or high-risk Party in any organization, or
  a worker with no sole row in the post's organization, has no photo and is
  named only by an alias or not at all. Since AL-2671
  (`20270250040000_al2671_engagement_privacy.sql`, grants unchanged) it
  answers no row, because it keyed each commenter by login id. A member reads
  comments, with their authors' names and no login id, through
  `public.post_comments_for_reader(uuid)`, a `postgres`-owned definer that
  `authenticated` alone executes.
- `public.donor_is_restricted_party(public.donors)` (AL-2678, WP5 part
  2-r2s, `20261126060000_wp5_2r2s_donor_restricted_party.sql`) is a computed
  column for the service key: false only when the donor has a Party in its
  own organization and every Party linked to its login, or to a login of that
  Party, in any organization, is standard or sensitive; never NULL. It is
  owned by `postgres`, has an empty search path, and its migration revokes
  `PUBLIC`, `anon`, `authenticated` and `service_role` by name and grants
  `service_role` alone. It is a definer because it reads other people's
  rows (the logins and Parties of other organizations) that no caller's own
  privileges reach, and it reveals only the one boolean.
  `tests/unit/acceptance/issue-2678/supporter-redaction.realstack.acceptance.test.ts`
  asserts the owner, the search path and the exact grantees, and
  `supporter-names.postgrest` that a donor's token and `anon` get `42501`.
- The `authz` INVOKER helpers `current_user_id()` and `current_tenant_id()`
  keep `PUBLIC` EXECUTE; they run with the caller's privileges and gain nothing.
- Since the second release of WP2b (AL-2675,
  `20261119135300_request_tenant_policies.sql`), `has_membership` and
  `has_staff_membership` keep these grants and judge the request's one
  assignment, through `authz.request_assignment()`. The request-tenant helpers
  it adds (`authz.request_tenant_id()`, `request_assignment_id()`,
  `request_assignment()`, `assignment_is(...)`, `assignment_is_tenant_admin()`,
  `assignment_holds(text)`, `caller_profile_ids()`, `caller_tenant_ids()`) are
  owned by `postgres` and executable by `authenticated` and `service_role`
  only; so `anon` calling `current_tenant_id()` gets `42501`. It marks
  `authz.is_super_admin()` and `authz.current_user_id()` `PARALLEL SAFE`.
  The commenter read, `public.post_comment_authors(uuid)`, ships with the
  first release of WP2b, not this one (council R1). `tenant_guard` keeps its
  `EXECUTE` on `has_membership` and `has_staff_membership` (AL-2674's
  command-lane migration asserts it); nothing in `tenant_guard` or
  `platform` calls them, and after this migration no policy in `public` does.
- WP5 part 1 (AL-2678, `20261125050100_parties_account_links_and_own_rows.sql`)
  adds one more `authz` definer, `authz.caller_missionary_ids()`: the ministry
  assignments the signed-in caller is linked to through `account_links` in
  the request's tenant, for the missionary branches of the own-row policies.
  It is owned by `postgres`, has an empty search path, is revoked from
  `PUBLIC`, `anon`, `authenticated` and `service_role` by name, and is
  executable by `authenticated` and `service_role` only.
- The gated readers (AL-2671,
  `20270324010000_al2671_donor_and_missionary_gated_readers.sql`) add its
  donor counterpart, `authz.caller_donor_ids()`: the donors the signed-in
  caller is linked to through `account_links` in the request's tenant, for the
  own-donor branches of the `donor_feed_preferences`, `follows` and `posts`
  policies. It is owned by `postgres`, has an empty search path, is revoked
  from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` by
  name, and is executable by `authenticated` only.
- The partner updates rule (AL-3534,
  `20270357366576_al3534_givers_read_partner_updates.sql`) adds
  `authz.caller_partner_assignments()`: the ministry assignments whose
  partners-only updates the signed-in caller may read in the request's tenant,
  for the partners-only branch of the `posts` policy, which no longer calls
  `authz.caller_donor_ids()` itself. It has the same owner, search path,
  revokes and one grant.
- The person-record notes migration (AL-2671, fragment
  `function-execute-grants/al-2671-person-record-notes.md`) adds
  `authz.crm_note_author_names()`: for active staff of the request's tenant,
  the name to show for each author of a CRM note the caller may read.
  Only administrators see authors who wrote exclusively restricted notes.
  Authors whose own records are restricted or high risk use a public alias
  or “Name withheld”. The CRM notes list calls it. Since `20270357366584` it
  takes the names from `private.crm_note_author_names(uuid, uuid[])`, which only
  `postgres` may execute. It is owned by `postgres`, has an
  empty search path, is revoked from `PUBLIC`, `anon`, `authenticated`,
  `service_role` and `tenant_guard` by name, and is executable by
  `authenticated` only.
- The 8 `authz staff tenant …` policies on `crm_command_logs`,
  `crm_record_links` and `crm_merge_candidates` were `TO public` and call these
  helpers. They are now `TO authenticated`, with USING and WITH CHECK
  unchanged. Hosted defaults give `anon` table privileges, so without this
  `anon` would get `permission denied for function is_super_admin` instead of
  0 rows. Since the second release of WP2b (AL-2675) five of them are
  dropped: the insert of `crm_command_logs` and the insert and update of
  `crm_merge_candidates` with their write grants, and the insert and update of
  `crm_record_links`, where signed-in users never held a write grant. The
  three read policies that stand carry the request's tenant
  (`tenant-policy-activation-review.md`, Q7 and Q8). WP4a's second part (AL-2677) drops
  `crm_merge_candidates` with its read policy
  (`20261121030001_drop_crm_merge_candidates.sql`), so two stand, and the
  rollback below no longer applies to that table's three lines.

`tests/unit/security/authz-definer-execute-grants.test.ts` fails the build if
a forward migration defines an `authz` SECURITY DEFINER function that is not in
its `AUTHZ_DEFINER_GRANTS` list, grants an `authz` function or
`current_user_memberships` to `PUBLIC` or `anon`, or grants `anon` USAGE on
`authz`. The real-stack acceptance test for #2270 checks the grantee sets on a
migrated database, including after simulating the hosted defaults.

## Adding an `authz` SECURITY DEFINER helper

In the migration that creates it:

1. `REVOKE ALL ON FUNCTION authz.<name>(<args>) FROM PUBLIC, anon;`
2. `GRANT EXECUTE ON FUNCTION authz.<name>(<args>) TO <exact roles>;`
3. Add the function to `AUTHZ_DEFINER_GRANTS` in the static test and a row to
   the table above.

The same applies to any SECURITY DEFINER function in `public`: revoke `PUBLIC`
and every role that must not call it by name, never `PUBLIC` alone. Policies
that call DEFINER helpers should name their roles (`TO authenticated`) rather
than default to `public`.

## Why the development project has `current_user_memberships` and production does not

This is release lag, not an orphaned function.

- The function came in with `20260802041500_current_user_memberships_rpc.sql`
  (commit `fe954896`, PR #974, merged to `develop` on Aug 1, 2026). It is on
  `develop`, unchanged.
- The `production` branch was last released at `fb168d89` (#384, Jun 20, 2026).
  Its newest migration is `20260515140948_native_pdf_studio_foundation.sql`, so
  the file is not there.
- The development project runs `develop`'s migrations; production runs the
  older branch's. `20260226113000` is identical on both, which is why the
  `authz` helpers carry `PUBLIC` EXECUTE on production too.

The repo stays the source of truth: the function is kept and its grants are
fixed. It is load-bearing on `develop`. Before `fe954896`, reading
`authz.memberships` through `.schema("authz")` returned PGRST106 and locked
every signed-in user out; dropping the function to match production would bring
that back.

## Production deploy

Applying this to production is a release step owned by the project owner, not
part of the PR.

- Production has none of the migrations after `20260515140948`. When it is next
  released, `20260802041500` (creates the function, revokes only `PUBLIC`) and
  `20261024163000` (this lockdown) must ship **in the same release**, so the
  `anon`/`service_role` window lasts only between two consecutive migrations in
  one push.
- The `authz` part needs only the foundation and CRM migrations, which
  production already has, but it ships through the normal release, not as a
  hotfix. Production is not exposed today: `anon` has no USAGE on `authz`.
- After applying, re-run the read-only grant check on the development project
  and on production and expect the table above.

### Manual revert

There is no rollback migration: reverting restores `PUBLIC` EXECUTE on the
`authz` helpers and re-opens the gaps described above. If a revert is needed
anyway, this restores the state the earlier migrations defined. It does not
re-grant `anon` or `service_role` on `current_user_memberships`, which no
migration intended. It applies only to a chain without
`20261119135300_request_tenant_policies.sql`. On a chain with it, it would
change grants and policy roles while that migration's predicates and helpers
stay, which restores no earlier state. Roll that migration back first with
its own file and procedure (`docs/ops/release-job.md`, "Rolling it back by
hand"), then this revert applies as written.

```sql
BEGIN;
GRANT EXECUTE ON FUNCTION authz.is_super_admin() TO PUBLIC;
GRANT EXECUTE ON FUNCTION authz.has_membership(UUID, authz.membership_role[]) TO PUBLIC;
GRANT EXECUTE ON FUNCTION authz.has_staff_membership(UUID, authz.staff_role[]) TO PUBLIC;
ALTER POLICY "authz staff tenant select crm_command_logs" ON public.crm_command_logs TO public;
ALTER POLICY "authz staff tenant insert crm_command_logs" ON public.crm_command_logs TO public;
ALTER POLICY "authz staff tenant select crm_record_links" ON public.crm_record_links TO public;
ALTER POLICY "authz staff tenant insert crm_record_links" ON public.crm_record_links TO public;
ALTER POLICY "authz staff tenant update crm_record_links" ON public.crm_record_links TO public;
ALTER POLICY "authz staff tenant select crm_merge_candidates" ON public.crm_merge_candidates TO public;
ALTER POLICY "authz staff tenant insert crm_merge_candidates" ON public.crm_merge_candidates TO public;
ALTER POLICY "authz staff tenant update crm_merge_candidates" ON public.crm_merge_candidates TO public;
SELECT pg_notify('pgrst', 'reload schema');
COMMIT;
```

## CRM table-preference functions (#2402)

`supabase/migrations/20261025125700_crm_table_preference_session_identity.sql`
replaces the five CRM table-view and table-preference writes. They used to be
SECURITY DEFINER functions for `service_role` that trusted the tenant, profile
and "can manage defaults" flag passed as arguments. Their bodies move
unchanged to `private`, and thin `public` wrappers take their place. The
wrappers have no profile or actor arguments: they take the acting user from
`auth.uid()` and the acting profile from `public.profiles` where
`user_id = auth.uid()`.

| Function                                                                                                                        | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.create_crm_table_named_view(uuid, text, text, boolean, integer, text, jsonb)`                                           | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_crm_table_named_view(uuid, text, text, text, boolean, boolean, boolean, integer, text, boolean, jsonb, boolean)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.delete_crm_table_named_view(uuid, text, text, text)`                                                                    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.save_crm_user_table_preference(uuid, text, text, boolean, integer, jsonb)`                                              | DEFINER  | `postgres` (owner), `authenticated` |
| `public.save_crm_tenant_table_default(uuid, text, text, boolean, integer, jsonb)`                                               | DEFINER  | `postgres` (owner), `authenticated` |

- Each wrapper is owned by `postgres` and uses `SET search_path = ''`. The
  migration revokes `PUBLIC`, `anon` and `service_role` by name, then grants
  `authenticated`.
- The original bodies (`private.<name>` with the old argument lists) and the
  helper `private.crm_table_preference_actor(uuid, text)` are EXECUTE for
  `postgres` only. `PUBLIC`, `anon`, `authenticated` and `service_role` are
  revoked by name, because `ALTER FUNCTION … SET SCHEMA` keeps the old ACL.
- Tenant rule (since AL-2675, NR-55; tightened by AL-2676). The caller must
  have a profile, `x-asym-tenant` must name the tenant passed (missing, blank —
  empty or ASCII spaces only — or another tenant fails with `42501`; malformed
  raises `22P02`), and the caller must resolve a live `staff` membership in
  that tenant through `authz.caller_assignment`: the row `x-asym-assignment`
  names, or, with no `x-asym-assignment` header, the caller's one live
  membership row of any class in that tenant (which must be `staff`). No
  `auth.uid()`, no profile, no such row, or several live rows of any class
  there with no `x-asym-assignment` header fails with `42501` before the body
  runs, so nothing is written. `profiles.role`, `profiles.tenant_id` and
  `super_admin` are not read.
- Tenant defaults. A caller whose selected row holds
  `crm.gift_history.manage_view_defaults` (the tenant administrator) may save
  them and change `delegatedManagerProfileIds`. A profile listed there may save
  but not change the list. Anyone else gets `42501`. The audit row's `actor_profile_id` and
  the record's `updated_by` are the caller's profile.
- `authenticated` can now call these through the Data API without the route's
  zod checks, so the wrappers also reject a table id other than
  `crm.giftHistory` and a view name outside 1–80 characters after trimming
  (`22023`).
- Callers: the admin CRM table-preference routes
  (`packages/api/src/admin/crm/table-preferences/route.ts`) make these calls
  with the request's session client
  (`packages/api/src/shared/request-session-client.ts`: bearer header, else
  cookies), never `supabaseAdmin`. Reads still use the service-role client.
  E2E auth-bypass requests have no Supabase session, so these writes fail with
  `42501` there; no e2e spec uses these routes.
- `tests/unit/security/authz-definer-execute-grants.test.ts` pins the
  migration's revoke and grant statements and fails the build if any
  migration grants these functions to `PUBLIC` or `anon`. The #2402 real-stack
  acceptance test checks the grantee sets, including after simulating the
  hosted defaults.

### Deploy

Applying migrations to a hosted project is a release step owned by the project
owner, not part of the PR.

- Production has none of `20260611160000`, `20260611170000` or this migration
  yet. When it is next released, all three ship **in the same release** as
  the app code that calls the wrappers with the session client.
- Development project: apply the migration and deploy the matching app build
  together, in one window. If the migration lands first, the old app's
  service-role writes get `42501`. If the app lands first, its calls don't
  match the old signatures. Either way table-preference writes return 500
  until both are in place. Reads are not affected.

### Rollback

`supabase/migrations/rollback_20261025125700_crm_table_preference_session_identity.sql`
drops the wrappers and the actor helper, moves the bodies back to `public`
under their original signatures and grants EXECUTE to `service_role` only
(nothing to `anon` or `authenticated`). It touches no rows. Always revert the
app commit together with it: the restored bodies trust their arguments and
need the service-role caller.

## Same pattern, not fixed here

Under hosted default privileges, 20 of the `public` functions gained EXECUTE
for `anon` and/or `service_role` because their migrations revoked only `PUBLIC`
(or `PUBLIC`, `anon` and `authenticated`). They were outside #2270. (#2402
fixed the five SECURITY DEFINER CRM table-preference writes; see above.)

`anon` widened, beyond `current_user_memberships`, and fixed since by AL-2674:

- SECURITY INVOKER: `apply_crm_view_settings_patch`
  (`20260611160000_crm_table_preferences.sql`), `normalize_currency_code`,
  `normalize_money_currency` (`20261003051630_currency_foundation.sql`).
  `20261117034926_close_default_privileges_and_demo_grants.sql` revokes
  `PUBLIC`, `anon` and `authenticated` on all three by name, and asserts that
  neither `anon` nor `authenticated` can execute them. Since WP8a part 2,
  slice R2a (AL-2681), `tenant_guard` also executes `normalize_currency_code`,
  which the currency triggers on `donations` and `staged_gifts` call as the
  inserting role when the guard inserts a line-based intake or its staged
  gift. The same migration
  removes `postgres`'s default privileges in `public` for `anon` and
  `authenticated`, so new functions there get no grant to either by default.

`service_role` widened only (low risk, since `service_role` bypasses RLS), and
still open, from
`20260718013531_eve_admin_memory_tracer.sql`,
`20260718015747_eve_approval_budget_policy.sql`,
`20260718093000_eve_email_discord_notifications.sql` and
`20260718102000_eve_final_launch_verification.sql`:
`append_eve_admin_memory_audit`, `append_eve_approval_budget_audit`,
`append_eve_model_policy_audit`, `assert_eve_admin_memory_owner`,
`assert_eve_launch_profile`, `assert_eve_model_policy_change_allowed`,
`assert_eve_policy_actor_tenant`, `assert_eve_retention_actor`,
`contains_eve_admin_memory_exclusion`, `enforce_eve_ai_settings_grant_tenant`,
`enforce_eve_policy_permission_tenant`, `has_eve_policy_permission`,
`is_eve_launch_safe_text`,
`record_eve_policy_decision`, `validate_eve_notification_recipient`.

Also noted and left unchanged: `authz.is_super_admin()` uses
`SET search_path = public` rather than `''`, and `20260226113000` grants
`CREATE ON SCHEMA authz TO service_role`.

## Membership functions added by AL-2675 (WP2a)

| Function                                                                                     | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.tenant_member_directory(uuid)`                                                       | DEFINER  | `postgres` (owner), `authenticated` |
| `authz.assignment_capabilities(uuid)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.begin_human_command(uuid, text)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `authz.caller_assignment(uuid, authz.membership_role)`                                       | INVOKER  | `postgres` (owner)                  |
| `private.profile_in_tenant(uuid, uuid)`                                                      | INVOKER  | `postgres` (owner)                  |
| `authz.memberships_lifecycle()` (trigger)                                                    | INVOKER  | `postgres` (owner)                  |
| `public.tenant_member_profiles(uuid, uuid[], uuid[], boolean, text, boolean, uuid, integer)` | INVOKER  | `postgres` (owner), `service_role`  |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting. `tenant_member_profiles`, added by the WP2a sweep, is the
service-key reader of a tenant's memberships joined to profiles: the server
code that needs a tenant's members, approvers or notification recipients
reads them there, never by filtering `profiles` on `tenant_id` or `role`
(NR-68). It returns named columns and serves the server's own notification,
approval and history work. Mission Control's users list reads the member
directory instead, on the caller's own token (council round 1 on WP2a, F8). `begin_human_command` replaces the one-argument function of
AL-2674; its second argument, the capability, defaults to NULL.

## Member Care functions added by AL-2677 (WP4b part 1)

| Function                                                          | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.member_care_directory_rows(uuid, uuid, integer)`          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.create_care_thread_post(uuid, text)`                      | INVOKER  | `postgres` (owner), `authenticated` |
| `public.create_care_private_note(uuid, text)`                     | INVOKER  | `postgres` (owner), `authenticated` |
| `public.upsert_care_goal(uuid, text, text, date, uuid)`           | INVOKER  | `postgres` (owner), `authenticated` |
| `public.log_care_activity(uuid, text, text)`                      | INVOKER  | `postgres` (owner), `authenticated` |
| `public.upsert_care_requirement(uuid, text, integer, text, uuid)` | INVOKER  | `postgres` (owner), `authenticated` |
| `public.set_manual_attention_flag(uuid, boolean)`                 | INVOKER  | `postgres` (owner), `authenticated` |
| `private.share_lock_tenant(uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.profile_display_name(uuid)`                              | DEFINER  | `postgres` (owner), `tenant_guard`  |

Each revokes `PUBLIC`, `anon`, `authenticated`, and `service_role` by name
before granting. `authz.request_tenant_id()` additionally grants `EXECUTE` to
`tenant_guard` (alongside `authenticated` and `service_role`) so the six care
commands enforce non-null request-tenant binding on direct calls.

## Site functions added by AL-2676 (WP3a part 1b)

| Function                                         | Security | EXECUTE grantees (exact)                                    |
| ------------------------------------------------ | -------- | ----------------------------------------------------------- |
| `public.resolve_verified_host(text)`             | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.create_site(uuid, text)`                 | INVOKER  | `postgres` (owner), `authenticated`                         |
| `public.set_site_status(uuid, uuid, text)`       | INVOKER  | `postgres` (owner), `authenticated`                         |
| `public.set_account_brand(uuid, text)`           | INVOKER  | `postgres` (owner), `authenticated`                         |
| `public.designate_home(uuid, text)`              | INVOKER  | `postgres` (owner), `authenticated`                         |
| `tenant_guard.create_site(uuid, text)`           | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.set_site_status(uuid, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.set_account_brand(uuid, text)`     | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.designate_home(uuid, text)`        | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `private.share_lock_site_domain(uuid, text)`     | DEFINER  | `postgres` (owner), `tenant_guard`                          |
| `public.resolve_home_host(text)`                 | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.tenant_site_settings(uuid)`              | INVOKER  | `postgres` (owner), `authenticated`                         |
| `tenant_guard.tenant_site_settings(uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated`                     |

Each revokes `PUBLIC`, `anon`, `authenticated`, and `service_role` by name
before granting (`private.share_lock_site_domain` also revokes `tenant_guard`
before its one grant). `resolve_verified_host` and `resolve_home_host` (added
by WP3b part 2, AL-2676: the anonymous home read behind the redirect of a Site
name's account paths to home) are the two entries on
`docs/security/anon-definer-allowlist.json`. The two `tenant_site_settings`
rows (added by WP3b part 3, AL-2676) are the staff read of an organization's
Sites and brand under `sites.manage`, executable by `authenticated` only.

## Worker record functions added by AL-2678 (WP5 part 2-r2b1)

| Function                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------- | -------- | --------------------------------------- |
| `public.worker_records(uuid)`                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.reveal_worker_identity(uuid, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.reveal_worker_identity(uuid, uuid, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_party_restricted(uuid)`                    | DEFINER  | `postgres` (owner)                      |

Each new function revokes `PUBLIC`, `anon`, `authenticated` and
`service_role` by name before granting (`20261126180000_wp5_2r2b1_worker_record.sql`,
re-dated with the package). `worker_records` answers the request's
organization's staff only, never a legal name, and fills `has_legal_identity`
only for an assignment holding `safety.restrict_publication`; for any other
staff member it is NULL. The reveal is a human command needing the same
capability and a reason, and writes one `worker_identity_revealed` audit row
that holds the reason and the assignment, never the values. The same file
revokes `authenticated`'s `EXECUTE` on `public.read_party_restricted(uuid)`,
which had no caller outside tests, so the audited reveal is the one database
read of `private.party_restricted` a signed-in caller can make. It also
narrows `service_role` on `public.parties` from table `INSERT` and `UPDATE` to
`INSERT (id, tenant_id, display_name, import_batch_id, created_at, updated_at)`
and `UPDATE (display_name, import_batch_id, updated_at)`: the level, its
source, the alias and do-not-publish change only through the safety commands.
It replaces `tenant_guard.restrict_worker_publication` so that an alias the
safety normalization reduces to nothing is no alias; its owner (`tenant_guard`),
security and grantees (`tenant_guard`, `authenticated`) do not change, and the
file restates part 1's `REVOKE` and `GRANT` for it.

Migration `20270357366617` also revokes `service_role` DELETE on `public.parties`
to protect documented party kinds.

## Functions added by AL-2678 (WP5 rest, pull request 1)

| Function                                                                                          | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `public.donor_party_for_insert(uuid, uuid, text, text)`                                           | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.crm_notes_page(uuid, text, text, boolean, integer, integer)`                              | INVOKER  | `postgres` (owner), `authenticated`                |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated`                |
| `tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid)`                        | DEFINER  | `tenant_guard` (owner), `authenticated`            |
| `public.add_partner(uuid, uuid, text, text, text, text, text, uuid)`                              | INVOKER  | `postgres` (owner), `authenticated`                |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261126200000_wp5_rest_party_writer.sql`,
`20261126200100_wp5_rest_crm_pages.sql`,
`20261126200200_wp5_rest_add_partner.sql`). The Party writer is the one way
a donor insert names its Party (`begin_donation_saga`,
`atomic_create_donation_with_audit`, `tenant_guard.add_partner`, and WP8a's
next donor writer); it reads nothing from `auth` and writes only in the
tenant the transaction entered. The two page functions run on the caller's
token under row security; the relationships page reads no Member Care table
(AL-2899). `begin_donation_saga` and
`atomic_create_donation_with_audit` are replaced with their grants
(`service_role`) unchanged, and `authz.assignment_capabilities(uuid)` with
its owner and grantee (`tenant_guard`) unchanged.

## Functions added by AL-2681 (WP8a part 2 rest, pull request 1)

| Function                                                                                                                                                                                     | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.set_large_gift_threshold(uuid, bigint, text)`                                                                                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.resolve_gift_hold(uuid, uuid, text)`                                                                                                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_large_gift_threshold(uuid, bigint, text)`, `public.resolve_gift_hold(uuid, uuid, text)`                                                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.abandon_unpaid_intake(uuid, uuid)`                                                                                                                                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.abandon_unpaid_intake(uuid)`                                                                                                                                                         | INVOKER  | `postgres` (owner), `service_role`      |
| `private.grant_linked_donor_membership(uuid, uuid, uuid)`                                                                                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.insert_giver_donor(uuid, uuid, text, text, jsonb)`                                                                                                                                  | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.money_norm(text)`, `private.money_entered_name(text, text)`, `private.money_duplicate_donors(uuid, text, text, jsonb, uuid)`, `private.money_large_gift_hold(bigint, text, bigint)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.line_based_gift_lines(uuid, uuid[])`                                                                                                                                                 | DEFINER  | `postgres` (owner), `service_role`      |
| `public.actor_gifts_without_donor(uuid, uuid)`                                                                                                                                               | DEFINER  | `postgres` (owner), `service_role`      |
| `private.staged_gifts_hold_guard()` (trigger)                                                                                                                                                | DEFINER  | `postgres` (owner)                      |

`public.actor_gifts_without_donor(uuid, uuid)` (fix round F2) is a
`postgres`-owned STABLE definer with EXECUTE for `service_role` only: the
ids of a login's counted line-based gifts that have no donor yet, for the
donor portal. `public.admin_contributions_summary(uuid)` is replaced (F5)
with its owner and grants unchanged and its search path emptied.
`public.donor_portal_lifetime(uuid, uuid, uuid[])` (pull request 2a, issue
2857 item 8, `20261127050000_wp8a2_rest2a_item_zero.sql`) is a
`postgres`-owned STABLE definer with EXECUTE for `service_role` only: the
sum and count of a person's settled gifts, by the portal list's ownership
filters, so the lifetime figures do not depend on the 250 rows it shows. WP8b pull request 1 (`20261201030000`) drops it, with its grant;
`public.donor_portal_login_lifetime(uuid, uuid, uuid)` stays.

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127030100_wp8a2_rest_holds.sql`,
`20261127030200_wp8a2_rest_unpaid_and_unmatched.sql`,
`20261127030300_wp8a2_rest_apply_core.sql`,
`20261127030400_wp8a2_rest_review_and_reads.sql`). The two human commands open
with `tenant_guard.begin_human_command` and their capability
(`contributions.manage_settings`, `contributions.apply_corrections`), so the
request's `x-asym-tenant` must name the organization; the sweep's wrapper takes
no tenant and reads it from the stored intake. The trigger function is a
definer so that the hold it reads binds every writer of a staged gift, whatever
that writer's grants. `tenant_guard.apply_account_event` and
`tenant_guard.apply_payment_outcome` are replaced as their owner, with the same
security and grantees. `private.replace_line_based_allocations` does not exist:
the line-based review lives in the four-argument
`public.replace_staged_gift_allocations`, whose owner, security and grantees do
not change.

## Functions added by AL-2675 (WP2c rest, pull request A)

| Function                               | Security | EXECUTE grantees (exact)            |
| -------------------------------------- | -------- | ----------------------------------- |
| `platform.tenant_operators(uuid)`      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.tenant_operators(uuid)`        | INVOKER  | `postgres` (owner), `authenticated` |
| `platform.eve_history(integer)`        | DEFINER  | `postgres` (owner), `authenticated` |
| `public.platform_eve_history(integer)` | INVOKER  | `postgres` (owner), `authenticated` |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127035000_wp2c_rest_operator_reads.sql`). The two
platform commands begin with the shared operator check
(`platform.require_operator()`, an operator at `aal2`) and write nothing:
the launch-permission picker's list of an organization's operators, which
also requires that organization to be the request's `x-asym-tenant` and
active, and the caller to hold a live staff row there (the one
`x-asym-assignment` names, when it names one), and the assistant runtime's
audit rows recorded with no organization. `service_role` holds neither: the picker's
route reads on the caller's token and the operator area on the browser's
session.

## Functions added by AL-2681 (WP8a part 2 rest, pull request 2a)

| Function                                                                                                             | Security | EXECUTE grantees (exact)                    |
| -------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------- |
| `tenant_guard.begin_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)`       | DEFINER  | `tenant_guard` (owner), `service_role`      |
| `public.begin_line_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)`                   | INVOKER  | `postgres` (owner), `service_role`          |
| `tenant_guard.defer_payment_event(uuid, uuid, integer)`, `tenant_guard.reconcile_payment_account(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role`      |
| `public.defer_payment_event(uuid, integer)`, `public.reconcile_payment_account(uuid, jsonb)`                         | INVOKER  | `postgres` (owner), `service_role`          |
| `public.take_intake_rate_token(text)`                                                                                | DEFINER  | `postgres` (owner), `service_role`          |
| `public.checkout_giving_config(text, jsonb)`                                                                         | DEFINER  | `postgres` (owner), `anon`, `authenticated` |
| `public.money_due_work(integer)`                                                                                     | INVOKER  | `postgres` (owner), `service_role`          |
| `private.donation_intake_requests_sealed()` (trigger)                                                                | INVOKER  | `postgres` (owner)                          |

`public.begin_line_gift` reads its organization from the reviewed host lookup
`public.resolve_verified_host` (ruling W8-R41) and takes no tenant;
`public.defer_payment_event` and `public.reconcile_payment_account` read it from
the stored event and the stored account. `public.checkout_giving_config` is the
anonymous config read (W8-R18), listed in `anon-definer-allowlist.json`: one
output, the connected account, or nothing. `public.take_intake_rate_token`
counts an address's digest in a ten-minute window and trims ended windows in
the same call. `public.money_due_work` is an invoker over tables
`service_role` already reads, for the money schedule. `tenant_guard.claim_provider_event`
is replaced as its owner with the same security and grantees; a deferred event
answers terminal. Each file revokes `PUBLIC`, `anon`, `authenticated` and
`service_role` by name before granting
(`20261127050100_wp8a2_rest2a_intake_command.sql`,
`20261127050200_wp8a2_rest2a_guest_reads.sql`,
`20261127050300_wp8a2_rest2a_deferred_events.sql`).

## Functions added by AL-2678 (WP5 rest, pull request 2a)

| Function                                                 | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------- | -------- | ---------------------------------- |
| `private.login_party(uuid, uuid)`                        | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.record_claim_merge_candidate(uuid, uuid, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard` |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127060000_wp5_rest2_party_lock.sql`). Both refuse a
call outside the tenant the transaction entered (42501) and read nothing from
`auth`. `private.login_party` answers the Party a login resolves to in the
donor writer's order (account link, else sole worker row, else that login's
donor); `private.record_claim_merge_candidate` writes one open
`donor_merge_candidates` row for a claim refused because the login is tied to
another Party, by an account link, a worker row or its own donor, and never
merges. It records nothing when that other Party holds no donor or several,
when its one donor is the claimed donor, or when the pair is already open in
either direction; it reads under the advisory lock
(`donor_merge_candidate`, organization and the pair), so two refusals of one
pair at once record one. A claim refused for another reason (the token, the
person, the e-mail, the donor's contact, or a claimed donor already linked)
records nothing. `begin_donation_saga`,
`atomic_create_donation_with_audit` and `tenant_guard.redeem_account_claim`
are replaced, and `tenant_guard.add_partner` by
`20261127060100_wp5_rest2_add_partner_digest.sql`, each with its owner,
security and grantees unchanged.

## Functions added by AL-2680 (WP7 pull request 1)

| Function                                                                                                                                                                                                      | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.submit_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean, timestamptz, boolean)`, `tenant_guard.withdraw_own_ministry_update(uuid, uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.approve_ministry_update(uuid, uuid, integer)`, `tenant_guard.reject_ministry_update(uuid, uuid, integer, text)`                                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_ministry_update(uuid, uuid, text)`, `tenant_guard.set_publication_policy(uuid, uuid, text, text, text)`                                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lock_live_assignment(tenant_guard.command_context, text)`, `tenant_guard.own_ministry(tenant_guard.command_context)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.review_ministry_update(tenant_guard.command_context, uuid, text, integer, text)`                                                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.submit_ministry_update`, `public.withdraw_own_ministry_update`, `public.approve_ministry_update`, `public.reject_ministry_update`, `public.withdraw_ministry_update`, `public.set_publication_policy` | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.posts_review_on_write()`, `private.parties_withhold_posts()`, `private.post_child_tenant()` (triggers)                                                                                               | DEFINER  | `postgres` (owner)                      |
| `private.ministry_update_mode(uuid, uuid)`, `private.ministry_assignment_withheld(uuid, uuid)`                                                                                                                | INVOKER  | `postgres` (owner)                      |

## Functions added by AL-2680 (WP7 pull request 2b, profile)

`20261130010000_wp7_profile_update_image_nodes.sql` and `20261130010100_wp7_profile_revisions.sql`. Profile revisions and approved profile photos follow the same split: signed-in callers reach `public` wrappers and `authz` helpers; `private` stays owned by `postgres` (granted to `tenant_guard` only where commands need it).

| Function                                                                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.submit_profile_revision(uuid, text, text, text, uuid)`, `tenant_guard.withdraw_own_profile_revision(uuid, uuid)` (own-ministry) | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.review_profile_revision(uuid, uuid, text, text)` (`updates.review`)                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.submit_profile_revision(uuid, text, text, text, uuid)`, `public.withdraw_own_profile_revision(uuid, uuid)` (wrappers)                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_profile_revision(uuid, uuid, text, text)` (wrapper)                                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.worker_public_profile(public.missionaries)`, `public.post_author_photo(public.posts)` (computed columns)                              | DEFINER  | `postgres` (owner), `service_role`      |
| `authz.approved_profile_photo_uses(uuid)`                                                                                                     | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.lock_profile_party(uuid, uuid)`, `private.approve_profile_revision(uuid, uuid, uuid, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.approved_worker_profile(uuid, uuid)`                                                                                                 | INVOKER  | `postgres` (owner)                      |
| `private.withdraw_restricted_profile_revisions()` (trigger function for `parties_withdraw_profile` on `public.parties`)                       | DEFINER  | `postgres` (owner)                      |

`authz.approved_profile_photo_uses(uuid)` is not listed in `docs/security/identity-person-anchor.md` because it does not read `public.profiles` (it joins `media_uses`, `media_assets`, `tenants`, `ministry_profile_revisions`, `missionaries` and `parties`), and `#2256` keeps that file to the exact set of `profiles` readers.

Changed in place, with owner and grantees unchanged: `authz.ministry_update_asset_ids(text, jsonb)` (`20261130010000`, walks `content` arrays from a `type='doc'` root only), `private.worker_public_name_for(uuid, uuid)` (uses approved profile `display_name` and applies `parties.do_not_publish`), `authz.media_asset_candidates(uuid)`, `public.resolve_signed_in_media_access(uuid)` (adds approved profile photos and reviewer/author profile candidates), and `authz.post_comment_author_names(uuid)` (serves only a worker's approved custody photo, never `profiles.avatar_url`).

## Functions added by AL-2680 (WP7 pull request 2a, images)

`20261129070000_wp7_2a_images.sql`. The helpers a signed-in caller reaches live in `authz`, where `authenticated` holds USAGE and PostgREST serves nothing; `private` stays the command role's.

| Function                                                                                                                           | Security | EXECUTE grantees (exact)                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------- |
| `tenant_guard.start_own_media_upload(uuid, bigint, text)`, `tenant_guard.admit_own_media_finalize(uuid, uuid)` (own-ministry lane) | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `public.start_own_media_upload(uuid, bigint, text)`, `public.admit_own_media_finalize(uuid, uuid)` (wrappers)                      | INVOKER  | `postgres` (owner), `authenticated`                 |
| `public.resolve_signed_in_media_tenant(uuid)`                                                                                      | DEFINER  | `postgres` (owner), `authenticated`                 |
| `public.resolve_signed_in_media_access(uuid)`                                                                                      | INVOKER  | `postgres` (owner), `authenticated`                 |
| `authz.media_asset_candidates(uuid)`, `authz.post_comment_author_names(uuid)`                                                      | DEFINER  | `postgres` (owner), `authenticated`                 |
| `authz.media_use_is_live(uuid, uuid, integer)`, `authz.media_in_readable_update(uuid, uuid, uuid)`                                 | INVOKER  | `postgres` (owner), `authenticated`                 |
| `authz.ministry_update_asset_ids(text, jsonb)`                                                                                     | INVOKER  | `postgres` (owner), `authenticated`, `tenant_guard` |
| `private.require_own_update_media(uuid, uuid, uuid, text, jsonb)`, `private.record_media_uses(uuid, uuid, uuid)`                   | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `private.retained_update_media(uuid, uuid, uuid, uuid)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `private.approved_update_audience(public.posts)`                                                                                   | INVOKER  | `postgres` (owner)                                  |

The privileged readers check the request tenant and the approved update’s audience before returning candidate uses or commenter identities. The tenant resolver also returns the caller’s live reviewer assignment for cookie-only Mission Control requests.

Changed in place, with owner and grantees unchanged: `tenant_guard.delete_media_asset` (Web Studio assets only), `tenant_guard.save_ministry_update` and `tenant_guard.submit_ministry_update` (refuses an update naming an image that is not the caller's own ready upload; under the automatic policy writes the media uses of what it approved), `tenant_guard.review_ministry_update` (an approval writes the media uses), `public.resolve_staff_media_access(uuid)` (no ministry upload), and `public.post_comment_authors(uuid)`, now INVOKER over `authz.post_comment_author_names` (issue 2850 item 12).

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127070000_wp7_1_review.sql`,
`20261127070100_wp7_1_post_children.sql`). The first two commands are the
own-ministry lane (ruling Q2): they open with
`tenant_guard.begin_human_command(<tenant>, NULL)` and are admitted by the
catalog gate's reviewed own-ministry list; the others name their capability
(`updates.review`, `safety.restrict_publication`). The helpers run with the
calling command's rights. The two private readers are called only from the
posts trigger, as their owner. `post_author_public_name` keeps its
`service_role`-only grant.

## Functions added by AL-2680 (WP7 pull request 1e)

| Function                                                                                                      | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.save_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean, timestamptz, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.save_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean, timestamptz, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261129060000_wp7_1e_save_revision.sql`). The command is
the own-ministry lane (ruling Q2), admitted by the catalog gate's reviewed
own-ministry list: submit_ministry_update's save, answering the update's id
with the `updated_at` its own write stored. `submit_ministry_update` stays
until the contract step that refuses a null expected revision.

## Functions added by AL-2678 (WP5 rest, pull request 2b)

| Function                                                                           | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.confirm_worker_security_level(uuid, uuid, text, text, text)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.confirm_worker_security_level(uuid, uuid, text, text, text)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.insert_worker(uuid, text, uuid)`                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_worker(uuid, text, text, text, text, text, text, uuid, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.accept_worker_invitation(uuid, uuid, uuid)`                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.invite_worker(uuid, text, uuid, text, text, text, text, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.invite_worker(uuid, text, uuid, text, text, text, text, uuid, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127090000_wp5_rest2b_confirm_level.sql`,
`20261127090100_wp5_rest2b_create_worker.sql`,
`20261127090300_wp5_rest2b_worker_invitations.sql`). The two `private`
helpers refuse a call outside the tenant the transaction entered (42501):
`private.insert_worker` makes one Party (standard, unreviewed) and one worker
row with no login under the named or only legal entity;
`private.accept_worker_invitation` locks the invited worker's Party and worker
row, refuses a worker with another login or a linked login (55006) and a login
tied to another Party there (21000), then sets the worker's login where NULL
and adds the account link (`invitation`). The three commands are human
commands owned by `tenant_guard`. `tenant_guard.redeem_account_claim`
(`20261127090200_wp5_rest2b_claim_and_key_order.sql`),
`tenant_guard.accept_membership_invitation`
(`20261127090300_wp5_rest2b_worker_invitations.sql`) and
`public.member_care_directory_rows`
(`20261127090400_wp5_rest2b_care_worker_names.sql`) are replaced, each with
its owner, security and grantees unchanged.

## Functions added by AL-2671 (N4, pull request 1)

| Function                                                           | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------ | -------- | ---------------------------------- |
| `public.take_sign_in_attempt(text, text)`                          | DEFINER  | `postgres` (owner), `service_role` |
| `public.release_sign_in_attempt(text, text, timestamptz, boolean)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.clear_sign_in_account(text)`                               | DEFINER  | `postgres` (owner), `service_role` |
| `public.trim_sign_in_windows()`                                    | DEFINER  | `postgres` (owner), `service_role` |

`20261127100000_n4_sign_in_limits.sql`: Core's sign-in limits.
`public.take_sign_in_attempt` reserves a password attempt against the account
and the client address in one statement, under the rows' own locks, and
answers the window it was reserved in when it may go to the provider (not past
10 for the account nor 30 for the address in a fifteen-minute window), or
`NULL`; a refusal reserves nothing. `public.release_sign_in_attempt` gives a
reservation back to that window and no other when the provider accepted the
password (clearing the account's count there) or failed itself; a refused
password keeps its reservation. Both take the account's row before the
address's. `public.clear_sign_in_account` clears an account's count after a
recovery save; `public.trim_sign_in_windows` removes the rows of windows that
ended at least fifteen minutes ago and that no call holds, without waiting,
for the half-hourly dispatch scan ([sign-in-limits.md](sign-in-limits.md));
[AL-2671's window clean-up](function-execute-grants/al-2671-sign-in-window-cleanup.md)
added the fifteen minutes. All keep SHA-256 digests only in
`private.sign_in_windows`, take no organization and name nothing in `auth`.
The file revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting.

## Functions added by AL-2678 (WP5 rest, part C)

| Function                                                                                       | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `authz.workspace_assignment(uuid, uuid)`                                                       | INVOKER  | `postgres` (owner), `service_role` |
| `authz.workspace_place_for_write(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_post_delete(uuid, uuid, uuid, text, text)`                        | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_donor_write(uuid, uuid, uuid, jsonb)`                             | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_record(uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_record_write(uuid, uuid, jsonb)`                                  | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_tasks(uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb)`                        | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_activities(uuid, uuid, uuid[])`                                   | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_activity_create(uuid, uuid, uuid, text, text, text, timestamptz)` | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_follower_requests(uuid, uuid)`                                    | INVOKER  | `postgres` (owner), `service_role` |
| `public.missionary_workspace_follower_request_write(uuid, uuid, text, uuid, text, text)`       | INVOKER  | `postgres` (owner), `service_role` |

Each revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting (`20261127120000_wp5_rest2c_workspace.sql`). The resolver
answers the worker row a selected missionary membership reaches through its
login's account link and that link's Party, only when that row's login is the
membership's and the login holds no other worker row in the organization;
otherwise NULL. The ten entries take the organization and the membership,
never a profile or worker id, refuse a caller the resolver cannot place
(`55000`, hint `worker_record_not_set_up`) and scope by the worker's key.
Every writer but the record write places through
`authz.workspace_place_for_write`, which takes the login's key lock first,
and answers nothing for a row that is not the worker's; the record write
refuses with `40001` (hint `worker_record_changed`) when a re-link changed
its worker row's login under it. The ten stand beside the released
`missionary_*` handlers, whose names, arguments, answers and grants are
unchanged.
`tenant_guard.own_ministry` and `tenant_guard.add_partner`
(`20261127120100_wp5_rest2c_command_placement.sql`) and
`tenant_guard.confirm_worker_security_level`
(`20261127120200_wp5_rest2c_confirm_not_found.sql`) are replaced, each with
its owner, security and grantees unchanged.

## Functions added by AL-2681 (WP8a part 2 rest, pull request 2b)

| Function                                                   | Security | EXECUTE grantees (exact)                    |
| ---------------------------------------------------------- | -------- | ------------------------------------------- |
| `public.take_intake_attempt(text, text, text, text, uuid)` | DEFINER  | `postgres` (owner), `service_role`          |
| `public.purge_intake_attempts()`                           | DEFINER  | `postgres` (owner), `service_role`          |
| `public.checkout_giving_config(text, jsonb, text, uuid)`   | DEFINER  | `postgres` (owner), `anon`, `authenticated` |
| `public.donor_portal_login_lifetime(uuid, uuid, uuid)`     | DEFINER  | `postgres` (owner), `service_role`          |

`20261128080100_wp8a2_rest2b_limit_and_config.sql` drops
`public.take_intake_rate_token(text)`, `private.intake_rate_windows` and
`public.checkout_giving_config(text, jsonb)`, and creates the three forms above
it names. `public.take_intake_attempt` is the limit of gift attempts: two
buckets over a rolling ten minutes (the Site with the client address, or the
organization with it for an account-area gift: fewer than 30 unpaid and 250 in
all; for a signed-in gift also the session's user: fewer than 6 unpaid and 15
in all; the person bucket counts the person's gifts in every organization),
kept in `private.intake_rate_attempts`, one row for each bucket and gift (an
organization and a client key), which stores only SHA-256 digests of the
bucket and the client key, holds no grant for any API role, and
restricts its organization's deletion. `public.purge_intake_attempts` removes
every row older than the window that no running attempt holds; the money
schedule calls it on each tick.
`public.checkout_giving_config` is told which surface asks and, given a source
Site, answers its primary domain when it is a current Site of the host's
organization (the way back); the allowlist still lists three functions.
`public.donor_portal_login_lifetime` counts a login's donorless line-based
gifts by its own intake contacts, with no capped list
(`20261128080000_wp8a2_rest2b_item_zero.sql`, which also replaces
`tenant_guard.claim_provider_operation`, `tenant_guard.apply_account_event` and
`tenant_guard.begin_line_gift` as their owner with the same security and
grantees, and `public.money_due_work` with the same security and grantees; it
now leaves out a provider request the claim would refuse for an inactive
organization or binding, unless its attempts or send window have run out).

## Functions added or replaced by AL-2671 (N4 1b, sign-in leftovers)

| Function                                               | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------ | -------- | ---------------------------------- |
| `private.accepted_invitation_answer(text, text, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard` |

`20261129020000_n4_1b_accept_on_name.sql` revokes `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting.
`private.accepted_invitation_answer` takes no lock and writes nothing: for an
invitation the same login has already accepted, after the same constant-time
verifier check as `private.resolve_invitation_for_caller`, it answers that
acceptance as it was answered, from the invitation and its audit row, while
what it granted still stands: the membership it names active and not revoked,
holding the role, staff sub-role and administrator flag the invitation granted
(`20261129050100`, issue 2877 item 13), the organization active and, for a
worker invitation, the login still tied to that worker.
`tenant_guard.accept_membership_invitation` is replaced with its owner,
security and grantees unchanged: when the request's `x-asym-tenant` names an
organization it refuses another organization's invitation (42501) before it
enters the organization; it answers a retry by the login that accepted
through the reader above, also one that overlapped the first (after the
invitation's locked read, an invitation no longer issued asks the reader before
it refuses); a worker invitation's READ COMMITTED check comes
before the organization's lock; and a login already holding the membership a
worker invitation grants keeps it when tied to the worker.

## Functions changed by AL-2681 (WP8a part 2 rest, part C, item zero)

| Function                                                 | Security | EXECUTE grantees (exact)                    |
| -------------------------------------------------------- | -------- | ------------------------------------------- |
| `public.checkout_giving_config(text, jsonb, text, uuid)` | DEFINER  | `postgres` (owner), `anon`, `authenticated` |

`20261129040000_wp8a2_rest2c0_item_zero.sql` replaces
`public.checkout_giving_config` with the same arguments, owner, security and
grantees; it also answers `recipient_name` for exactly one asked target it
admits: a worker's name, or that of the worker a fund is tied to, by
`private.worker_published_name` (an invoker function with no grant: WP5's
public name, and nothing for a Party marked `do_not_publish`), and nothing for
a fund not tied to a worker. A refusal is unchanged. The allowlist still lists
three functions. It also replaces `public.take_intake_attempt` (a bucket that
already holds the attempt is not asked for capacity; rows are stored at the
clock's time) and `public.purge_intake_attempts` (its cutoff computed once),
each with its owner, security and grantees unchanged.

## Functions added by AL-2671 (N4 2a, the doorway and recovery)

| Function                                                                                               | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `public.admit_recovery_recipient(bigint, text)`                                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `public.issue_protected_link(bigint, text, text, uuid, text, text, bytea, bytea, integer)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.redeem_protected_link(text, text, bytea, bigint, bytea, bytea)`                                | INVOKER  | `postgres` (owner), `service_role`     |
| `public.seal_protected_landing(text, text, bytea, bigint, bytea)`                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_protected_landing(text, text, bytea, bigint)`                                             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.open_protected_landing(text, text, bytea, bigint, text)`                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.confirm_protected_landing(text, text, bytea, bigint, text, uuid)`                              | INVOKER  | `postgres` (owner), `service_role`     |
| `public.consume_protected_landing(text, text, bytea, bigint, text, uuid)`                              | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.admit_recovery_recipient(uuid, bigint, text)`                                            | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.issue_protected_link(uuid, bigint, text, text, uuid, text, text, bytea, bytea, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.redeem_protected_link(uuid, text, text, bytea, bigint, bytea, bytea)`                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.seal_protected_landing(uuid, text, text, bytea, bigint, bytea)`                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_protected_landing(uuid, text, text, bytea, bigint)`                                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.open_protected_landing(uuid, text, text, bytea, bigint, text)`                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.confirm_protected_landing(uuid, text, text, bytea, bigint, text, uuid)`                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.consume_protected_landing(uuid, text, text, bytea, bigint, text, uuid)`                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.advance_login_link_epoch(uuid)`                                                                | DEFINER  | `postgres` (owner), `service_role`     |
| `public.login_recovery_unused(uuid, timestamptz)`                                                      | DEFINER  | `postgres` (owner), `service_role`     |
| `public.take_link_issuance(text, text)`                                                                | DEFINER  | `postgres` (owner), `service_role`     |
| `public.take_link_issuance_lease(text)`                                                                | DEFINER  | `postgres` (owner), `service_role`     |
| `public.release_link_issuance_lease(text, uuid)`                                                       | DEFINER  | `postgres` (owner), `service_role`     |
| `private.login_link_epoch(uuid)`                                                                       | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.advance_login_link_epoch(uuid)`                                                               | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.login_by_email(text)`                                                                         | DEFINER  | `postgres` (owner), `tenant_guard`     |

`20261129050000_n4_2a_protected_action_links.sql` revokes `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting. The public link
wrappers take no organization: issuance and the recovery recipient check read
it from the verified name's `public.site_domains` row by its generation
(service_role reads two columns of that table, `generation` and `tenant_id`),
every later call from the link's own row by its selector (service_role reads
`selector` and `tenant_id` of `public.protected_action_links`). Every landing
call names the selector, the surface and the landing digest together. Each
`tenant_guard` command enters the link's organization first and re-checks the
name (its generation, the surface among its surfaces, the organization's home,
active or, for staff, ready), the expiry, the status and the login's epoch. A
recovery link goes only to an active, unrevoked member who is not a platform
operator; `private.login_by_email` finds the login by its address for that
check. The issuance lease functions keep one issuance per login at a time.
`20261129050100_n4_2a_retry_answer_grant.sql` replaces
`private.accepted_invitation_answer` with its owner and grantees unchanged.

## Functions added by AL-2671 (N4 2b, registration and invitations)

| Function                                                                                           | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.admit_link_recipient(bigint, text, text, text)`                                            | INVOKER  | `postgres` (owner), `service_role`     |
| `public.press_protected_link(text, text, bytea, bigint, bytea, bytea, bytea)`                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.stash_protected_landing_session(text, text, bytea, bigint, text, uuid, bytea)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.name_home_generation(bigint, text)`                                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `public.extend_link_issuance_lease(text, uuid, integer)`                                           | DEFINER  | `postgres` (owner), `service_role`     |
| `tenant_guard.admit_link_recipient(uuid, bigint, text, text, text)`                                | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.press_protected_link(uuid, text, text, bytea, bigint, bytea, bytea, bytea)`          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.stash_protected_landing_session(uuid, text, text, bytea, bigint, text, uuid, bytea)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.home_name_generation(uuid, text)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `private.protected_link_host(uuid, bigint, text)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.digests_equal(bytea, bytea)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.recovery_recipient_eligible(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.login_awaits_confirmation(uuid)`                                                          | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.live_invitation_expiry(uuid, text, text)`                                                 | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.invitation_admits_link(uuid, text, text, uuid, timestamptz)`                              | DEFINER  | `postgres` (owner), `tenant_guard`     |

`20261129080000_n4_2b_doorway_hardening_and_producers.sql` revokes `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting, and
replaces the 2a link commands (`issue`, `redeem`, `seal`, `read`, `open`,
`confirm` and `consume`), `tenant_guard.admit_recovery_recipient` and
`private.advance_login_link_epoch` with their signatures, owners, security and
grantees unchanged. The wrappers take no organization: admission and
`public.name_home_generation` read it from the verified name's generation, the
press and the stash from the link's row by its selector. The home name's
wrapper answers the generation of that organization's home name only when the
name serves the surface in the state it needs. An invitation link's press,
read, opening, stash and confirmation refuse it once its invitation is no
longer live, unless its recipient accepted it after the link was issued
(`private.invitation_admits_link`). An invitation link is admitted only for an address with a live
emailed membership invitation of the surface's role
(`private.live_invitation_expiry`), a registration link only on the donor
account surface for an address with no confirmed login.

## Functions added by AL-2671 (N4 2c, change of e-mail)

| Function                                                                                                                                    | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.issue_invitation_link(bigint, text, uuid, text, text, text, bytea, bytea, integer)`                                                 | INVOKER  | `postgres` (owner), `service_role`     |
| `public.issue_address_change(bigint, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.record_address_change(text, text, bytea, bigint, text, uuid)`                                                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.finish_address_change(text, text, bytea, bigint, text, uuid, uuid, boolean)`                                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `public.login_link_epoch(uuid)`                                                                                                             | DEFINER  | `postgres` (owner), `service_role`     |
| `tenant_guard.issue_invitation_link(uuid, bigint, text, uuid, text, text, text, bytea, bytea, integer)`                                     | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.issue_address_change(uuid, bigint, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_address_change(uuid, text, text, bytea, bigint, text, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.finish_address_change(uuid, text, text, bytea, bigint, text, uuid, uuid, boolean)`                                            | DEFINER  | `tenant_guard` (owner), `service_role` |
| `private.bound_invitation_admits_link(uuid, uuid, text, text, uuid, timestamptz)`                                                           | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.open_address_change(uuid, uuid, text, text, bigint, uuid, uuid)`                                                                   | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.record_address_change_side(uuid, text, uuid, bigint, timestamptz)`                                                                 | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)`                                                             | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.address_change_admits(uuid, uuid, text)`                                                                                           | DEFINER  | `postgres` (owner), `tenant_guard`     |

`20261130030000_n4_2c_change_of_email_and_link_rules.sql` revokes `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting. It replaces
`public.extend_link_issuance_lease`, the 2b recipient admission
(`tenant_guard.admit_link_recipient`, which gains the two address-change kinds)
and the 2b link commands (`issue`, `press`, `redeem`, `seal`, `read`, `open`,
`stash` and `confirm`) with their signatures,
owners, security and grantees unchanged. The wrappers take no organization:
issuance reads it from the verified name's generation, recording and finishing
from the link's row by its selector. An invitation link records its own
invitation (`public.protected_action_links.invitation_id`), and every later call
admits it through `private.bound_invitation_admits_link`; the older
`tenant_guard.issue_protected_link` no longer issues invitation links. A change
of address issues two links of one request in `private.login_address_changes`
(row security forced, no grant to any API role), records each pressed side, and
marks the request used when both are recorded; no function here sets a login's
address. `public.login_link_epoch` reads a login's link epoch for
`service_role`: the request route reads it before its password check, and
`public.issue_address_change` issues nothing once that epoch has moved.

## Functions added by AL-2681 (WP8b PR 2a, posting core)

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.set_legal_entity_tax_id(uuid, uuid, text, text)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_legal_entity_tax_id(uuid, uuid, text, text)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.review_staged_gift_allocations(uuid, uuid, jsonb, timestamptz, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.review_staged_gift_allocations(uuid, uuid, jsonb, timestamptz, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)`          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_auto_posting_enabled(uuid, boolean, text)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_auto_posting_enabled(uuid, boolean, text)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.staged_gift_is_legacy(uuid, uuid)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.worker_public_name_in_tenant(uuid, uuid)`                                  | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.refuse_posted_fact_mutation()` (trigger)                                   | INVOKER  | `postgres` (owner)                      |
| `private.posted_gifts_insert_guard()` (trigger)                                     | DEFINER  | `postgres` (owner)                      |
| `private.posted_gift_lines_balance_check()` (trigger)                               | DEFINER  | `postgres` (owner)                      |
| `private.receipt_sequence_monotonic()` (trigger)                                    | INVOKER  | `postgres` (owner)                      |
| `private.gift_receipt_facts_insert_guard()` (trigger)                               | DEFINER  | `postgres` (owner)                      |

Migrations `20261130051000`–`20261130051300` revoke `PUBLIC`, `anon`, `authenticated`
and `service_role` by name before granting. Every new human command opens with
`tenant_guard.begin_human_command`, requires `READ COMMITTED`, re-checks the locked
assignment, and writes SHA-256 digest-only `crm_command_logs` rows.

## Functions added or changed by AL-2681 (WP8c, pull request 1)

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.compare_provider_payments(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.compare_provider_payments(uuid, jsonb)`             | INVOKER  | `postgres` (owner), `service_role`     |

`20261201000000_wp8c1_payment_comparison_and_drift.sql` adds the comparison:
the guard function enters the account's organization first, locks the account,
refuses a live account or payment (`22023 live_mode_refused`) and a malformed
page, and stores at most one open reconciliation case and one task for each
PaymentIntent and kind; it writes no money row. The wrapper answers
`unknown_anchor` for an account it cannot find. The migration also replaces
`tenant_guard.reconcile_payment_account` (an access-lost reading is drift; it
answers the account's payments cursor) and `20261201000100_wp8c1_fourth_decline.sql`
replaces `tenant_guard.money_apply_payment_event` and, as its owner,
`tenant_guard.begin_line_gift` (a replay answers `unconfirmed` rather than
`closed` while a closed gift's PaymentIntent may still be paid), each with its
owner, security and grantees unchanged.

## Functions added or changed by AL-2681 (issue 2857 item 61, the repeat-gift check)

| Function                                                                                                                     | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.is_own_line_gift(uuid, uuid, uuid, uuid)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.check_signed_in_repeat_gift(uuid, text, text, jsonb, bigint, uuid, jsonb)`                                     | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.check_signed_in_repeat_gift(text, text, text, jsonb, bigint, uuid, jsonb)`                                           | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.begin_checked_line_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)`             | INVOKER  | `postgres` (owner), `service_role`     |

`20261201000200_wp8a_repeat_gift_check.sql` adds them. Each public wrapper
takes its organization from the verified host as `public.begin_line_gift` does
and refuses `42501 host_not_admitted` without one; each guard function enters
that organization first and runs only at READ COMMITTED. Both commands use
`private.is_own_line_gift` as the one rule for the login's own gift: its one
linked donor's, or one whose sealed contact row names this login as its actor.
The check refuses terms that could not be given before it writes anything,
reads only the login's own gifts and stores at most one pause row per key in
`public.signed_in_repeat_checks` (forced row security, the guard's isolation
policy, no API grant); the checked intake verifies the decision against that
row and begins the gift through the unchanged `tenant_guard.begin_line_gift`.
`public.purge_intake_attempts` is replaced with its owner, security and
grantees unchanged; it also removes expired pause rows.

## Functions changed by AL-2681 (WP8b pull request 1, the contract)

| Function                                                 | Security | EXECUTE grantees (exact) |
| -------------------------------------------------------- | -------- | ------------------------ |
| `private.stripe_raw_events_sealed()` (trigger)           | INVOKER  | `postgres` (owner)       |
| `private.donation_saga_outbox_legacy_frozen()` (trigger) | INVOKER  | `postgres` (owner)       |

`20261201030000_wp8b_contract.sql` drops, with their grants, the legacy
saga's thirteen signatures: `public.begin_donation_saga`,
`public.atomic_create_donation_with_audit`,
`public.claim_donation_saga_event`, `public.claim_due_donation_saga_events`,
`public.claim_donation_saga_event_with_fee_quote`,
`public.complete_donation_saga_event`, both
`public.record_donation_saga_failure` overloads,
`public.claim_stripe_raw_event`, `public.complete_stripe_raw_event`,
`public.record_stripe_raw_event_failure`, the three-argument
`public.replace_staged_gift_allocations(uuid, uuid, jsonb)` and
`public.donor_portal_lifetime(uuid, uuid, uuid[])`. The four-argument
`public.replace_staged_gift_allocations`, `public.donor_party_for_insert`,
`public.donor_portal_login_lifetime` and the anonymous
`public.checkout_giving_config(text, jsonb, text, uuid)` stay.
`private.donations_intake_generation()`, `private.staged_gifts_generation()`
and `private.donation_saga_outbox_kind()` are replaced with their owner,
security and grantees unchanged; each now refuses a legacy-format row to
every role but `postgres` (`23514`). `private.stripe_raw_events_sealed()` is
a `postgres`-owned invoker with EXECUTE revoked from `PUBLIC`, `anon`,
`authenticated` and `service_role` by name; it backs the triggers that refuse
every write to `public.stripe_raw_events` (`23514`).
`private.donation_saga_outbox_legacy_frozen()` is a `postgres`-owned invoker
with EXECUTE revoked from `PUBLIC`, `anon`, `authenticated` and
`service_role` by name; it backs the triggers that refuse an update, delete
or truncate of a `legacy_saga` outbox row to every role but `postgres`
(`23514`).

## Functions added by AL-2676 (N5 pull request 1, domain onboarding and proofs)

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.start_domain_verification(uuid, text, uuid, text[], text)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.cancel_domain_verification(uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.touch_domain_verification_check(uuid, uuid)`                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_tenant_domain_onboarding(uuid)`                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.activate_domain(uuid, text)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_first_domain_verification(uuid, text, uuid, text[], text, text)`         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.touch_operator_domain_verification_check(uuid, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_domain_attachment(uuid, text, text)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.designate_first_home(uuid, text, text)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_operator_domain_onboarding(uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.claim_verified_domain(uuid, timestamptz, jsonb)`                               | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb)`             | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.start_domain_verification(uuid, text, uuid, text[], text)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.cancel_domain_verification(uuid, uuid)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.touch_domain_verification_check(uuid, uuid)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_tenant_domain_onboarding(uuid)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.activate_domain(uuid, text)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb)`                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `platform.start_first_domain_verification(uuid, text, uuid, text[], text, text)`       | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.touch_operator_domain_verification_check(uuid, uuid)`                        | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.record_domain_attachment(uuid, text, text)`                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.designate_first_home(uuid, text, text)`                                      | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.read_operator_domain_onboarding(uuid)`                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.validate_domain_host(text)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.is_reserved_domain_host(text)`                                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.is_domain_onboarding_enabled(uuid)`                                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.claim_site_domain(uuid, uuid, timestamptz, jsonb)`                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.activate_site_domain(uuid, text, uuid, uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migrations `20261201040000` and `20261201040100` revoke `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting. `public.site_domains`
and `public.site_domains_generation_seq` keep owner-only writes and zero new
write grants; the worker wrappers `public.claim_verified_domain` and
`public.record_domain_check` take no host or tenant argument and anchor
`tenant_id` from `public.site_domain_verification_attempts` (`service_role`
column `SELECT (id, tenant_id)`) and `public.site_domains` (existing
`service_role` column `SELECT (generation, tenant_id)`).

## Functions added by AL-2680 (WP7 pull request 3, Publish)

| Function                                                                                                                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.set_publication_reach_default(uuid, text, text)`                                                                                                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.fulfil_site_publish(uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)`                              | INVOKER  | `postgres` (owner), `service_role`      |
| `public.withdraw_site_release(uuid, uuid, text, uuid, text, text)`                                                                                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.reveal_site_release(uuid, uuid, text)`                                                                                                                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.contain_media_asset(uuid, uuid, text)`                                                                                                                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_missionary_subject(uuid, uuid)`                                                                                                                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_fund_subject(uuid, uuid)`                                                                                                                                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_publish_hosts(uuid)`                                                                                                                                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_live_site_pages(uuid, uuid, text)`                                                                                                                                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_publish_hold(uuid, text, uuid)`                                                                                                                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_publication_reach_default(uuid, text, text)`                                                                                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)`                  | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.withdraw_site_release(uuid, uuid, text, uuid, text, text)`                                                                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.reveal_site_release(uuid, uuid, text)`                                                                                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.contain_media_asset(uuid, uuid, text)`                                                                                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.normalize_site_page_path(text)`                                                                                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.is_core_publish_host(uuid, text)`                                                                                                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.extract_core_links_from_body(uuid, jsonb)`                                                                                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.resolve_referenced_page_targets(uuid, uuid, text, text[])`                                                                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.fold_name_for_screening(text)`                                                                                                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.web_address_segment_for_screening(text)`                                                                                                                                             | INVOKER  | `postgres` (owner)                      |
| `private.screened_address_lines(text)`                                                                                                                                                        | INVOKER  | `postgres` (owner)                      |
| `private.withheld_folded_names_for_parties(uuid, uuid[])`                                                                                                                                     | DEFINER  | `postgres` (owner)                      |
| `private.lexical_inline_text(jsonb)`                                                                                                                                                          | INVOKER  | `postgres` (owner)                      |
| `private.walk_lexical_screened(jsonb)`                                                                                                                                                        | INVOKER  | `postgres` (owner)                      |
| `private.walk_screened_json(text, integer, text, jsonb)`                                                                                                                                      | INVOKER  | `postgres` (owner)                      |
| `private.extract_screened_entries(text, text, jsonb)`                                                                                                                                         | INVOKER  | `postgres` (owner)                      |
| `private.extract_release_screened_text(text, jsonb)`                                                                                                                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.screen_publish_withheld_names(uuid, text, jsonb, jsonb)`                                                                                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.check_publish_worker_safety(uuid, uuid[], uuid[], text)`                                                                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.media_asset_has_live_use(uuid, uuid)`                                                                                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.withdraw_site_releases_for_parties(uuid, uuid[], boolean)`                                                                                                                           | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_restricted_site_releases()`                                                                                                                                                 | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_party_restricted()`                                                                                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_profile_name()`                                                                                                                                            | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_profile_revision()`                                                                                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_fund_name()`                                                                                                                                               | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_account_link()`                                                                                                                                            | DEFINER  | `postgres` (owner)                      |
| `private.withdraw_site_releases_on_missionary_link()`                                                                                                                                         | DEFINER  | `postgres` (owner)                      |

`20261202011100_wp7_3_publish_commands.sql` creates all five new `tenant_guard` commands under `SET LOCAL ROLE tenant_guard` and sets their `REVOKE`/`GRANT` before `RESET ROLE`, replaces `tenant_guard.delete_media_asset` in place to enforce `private.media_asset_has_live_use`, and exposes `public.fulfil_site_publish` to `service_role` only with no tenant parameter (resolving `tenant_id` once from `public.publish_intents` where `service_role` holds `SELECT` only). `public.web_studio_missionary_subject` and `public.web_studio_fund_subject` are `postgres`-owned `SECURITY DEFINER` readers gated by `authz.current_tenant_id()` and `authz.assignment_holds('web_studio.edit')` that refuse `do_not_publish` workers and mask restricted/high-risk fund names and descriptions via `private.worker_published_name`.

## View and reader functions added or updated by AL-2681 (WP8b PR 2b, effective-amount view and readers)

| Object / Function                                                                                                             | Security                                         | Grantees (exact)                                   |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| `public.posted_gift_effective_lines` (view)                                                                                   | Definer-rights view (`security_invoker = false`) | `postgres` (owner) only (no API SELECT grant)      |
| `public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date)`                                                  | DEFINER                                          | `postgres` (owner), `authenticated`                |
| `public.posted_gift_anonymity_for_staff(uuid[])`                                                                              | DEFINER                                          | `postgres` (owner), `authenticated`                |
| `public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)`                                           | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.line_based_gift_lines(uuid, uuid[])`                                                                                  | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.donor_portal_login_lifetime(uuid, uuid, uuid)`                                                                        | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.admin_contributions_summary(uuid)`                                                                                    | INVOKER                                          | `postgres` (owner), `service_role`                 |
| `public.crm_donor_posted_summaries(uuid, uuid[])`                                                                             | DEFINER                                          | `postgres` (owner), `authenticated`                |
| `public.crm_donors_list(uuid)`                                                                                                | INVOKER                                          | `postgres` (owner), `authenticated`                |
| `public.search_crm_donors(uuid, text)`                                                                                        | INVOKER                                          | `postgres` (owner), `authenticated`                |
| `public.crm_donor_text_page(uuid, text, boolean, integer)`                                                                    | DEFINER                                          | `postgres` (owner), `authenticated`                |
| `public.missionary_workspace_follower_requests(uuid, uuid)`                                                                   | INVOKER                                          | `postgres` (owner), `service_role`                 |
| `public.claim_correction_receipt_snapshot(uuid, uuid, uuid, text, jsonb, boolean, integer)`                                   | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.check_correction_receipt_claim_current(uuid, uuid, uuid, uuid)`                                                       | DEFINER                                          | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.claim_contribution_refund_attempt_locked(uuid, uuid, bigint, text, uuid, uuid, text)`                                 | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.note_contribution_refund_recovery(uuid, uuid, timestamptz, text, boolean)`                                            | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.contribution_refund_replay_current(uuid, uuid, timestamptz)`                                                          | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.advance_contribution_refund_attempt(uuid, uuid, timestamptz, jsonb, jsonb)`                                           | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.finalize_contribution_refund_attempt_locked(uuid, text, timestamptz, jsonb, text, boolean, jsonb)`                    | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.release_contribution_refund_claim_locked(uuid, text, timestamptz, uuid)`                                              | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.converge_contribution_refund_attempt_locked(uuid, uuid, jsonb, uuid)`                                                 | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `public.apply_contribution_adjustment_locked(uuid, uuid, text, jsonb, text, uuid, text, text, text, uuid, uuid, text, jsonb)` | DEFINER                                          | `postgres` (owner), `service_role`                 |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)`                                              | DEFINER                                          | `tenant_guard` (owner), `authenticated`            |

Migration `20261202020000_wp8b_2b_effective_view_and_readers.sql` revokes `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting.
`public.posted_gift_effective_lines` is created without `security_invoker` (a
definer-rights view owned by `postgres`), and direct `SELECT` on it is revoked from
every API role; staff sessions read through `public.posted_gift_effective_lines_for_staff`
and `public.posted_gift_anonymity_for_staff`
gated by `authz.current_tenant_id()` and `authz.staff_read()`, and server services read
through `public.posted_gift_effective_lines_for_tenant` (`service_role` only).
`public.claim_correction_receipt_snapshot`, `public.check_correction_receipt_claim_current`,
`public.claim_contribution_refund_attempt_locked`,
`public.finalize_contribution_refund_attempt_locked`,
`public.release_contribution_refund_claim_locked`,
`public.converge_contribution_refund_attempt_locked`,
and `public.apply_contribution_adjustment_locked` are `SECURITY DEFINER` (`service_role` only)
so they can lock `public.contribution_correction_requests`, `public.donations`, and
`public.staged_gifts` identically on plain Postgres and hosted Supabase without widening
`service_role` table grants; `tenant_guard.approve_and_post_staged_gift` preserves its
`tenant_guard` owner and `authenticated`-only grant; `public.admin_contributions_summary`
and `public.missionary_workspace_follower_requests` are `SECURITY INVOKER` granted to
`service_role` only; `public.crm_donor_posted_summaries` is `SECURITY DEFINER` (`authenticated` only, gated by
`authz.current_tenant_id()` and `authz.assignment_is('staff')`) so indexed CRM pages can
aggregate posted totals and last-gift dates for only the page's donor IDs; `public.crm_donors_list` and `public.search_crm_donors`
are `SECURITY INVOKER`, and `public.crm_donor_text_page` is `SECURITY DEFINER` since migration
`20270325010000_al2671_r50a_staff_gift_readers.sql`; all three are granted to `authenticated` only.

## Functions added or changed by AL-2681 (WP8d, pull request 1)

| Function                                                                       | Security | EXECUTE grantees (exact)                    |
| ------------------------------------------------------------------------------ | -------- | ------------------------------------------- |
| `private.funds_default_fund_kind()`                                            | INVOKER  | `postgres` (owner)                          |
| `private.create_legal_entity_with_starter_funds(uuid, text, text, text, text)` | INVOKER  | `postgres` (owner)                          |
| `private.normalize_fund_text(text)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`          |
| `private.fund_has_money_history(uuid, uuid)`                                   | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.lock_contribution_adjustment_funds()`                                 | DEFINER  | `postgres` (owner)                          |
| `tenant_guard.create_organization_fund(uuid, uuid, text, text, text, text)`    | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `tenant_guard.update_organization_fund(uuid, uuid, text, text, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `tenant_guard.set_organization_fund_visibility(uuid, uuid, text, text)`        | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `tenant_guard.set_organization_fund_shortcuts(uuid, uuid[])`                   | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `tenant_guard.pin_organization_fund(uuid, uuid)`                               | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `tenant_guard.close_organization_fund(uuid, uuid, text)`                       | DEFINER  | `tenant_guard` (owner), `authenticated`     |
| `public.create_organization_fund(uuid, uuid, text, text, text, text)`          | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.update_organization_fund(uuid, uuid, text, text, text, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.set_organization_fund_visibility(uuid, uuid, text, text)`              | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.set_organization_fund_shortcuts(uuid, uuid[])`                         | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.pin_organization_fund(uuid, uuid)`                                     | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.close_organization_fund(uuid, uuid, text)`                             | INVOKER  | `postgres` (owner), `authenticated`         |
| `public.list_public_organization_funds(text)`                                  | DEFINER  | `postgres` (owner), `anon`, `authenticated` |

`20261203010000_wp8d_1_org_funds_schema.sql` and
`20261203010100_wp8d_1_org_funds_commands_and_checkout.sql` revoke `PUBLIC`,
`anon`, `authenticated`, and `service_role` by name before granting. Every
organization-level fund command opens with
`tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings')`,
requires `READ COMMITTED`, re-checks the locked assignment under
`private.share_lock_tenant`, and writes `crm_command_logs` (digest-only) and
`audit_logs` rows, with one exception: `tenant_guard.pin_organization_fund` on
a fund that is already pinned changes nothing, returns `changed: false`, and
writes neither row. `private.lock_contribution_adjustment_funds()` is the
function of the trigger `contribution_adjustments_lock_destination_funds`
(after an insert, or a change of `tenant_id` or `effective_values`, on
`public.contribution_adjustments`): it takes `FOR KEY SHARE` on each
destination fund of the row's tenant and grants EXECUTE to no role, since
PostgreSQL does not check EXECUTE when a trigger fires.
`public.list_public_organization_funds(text)` is the fourth
entry on `docs/security/anon-definer-allowlist.json` (Ruling 4). Replaced in
place with owner, security, and grantees unchanged: `platform.provision_tenant`
(calls `private.create_legal_entity_with_starter_funds`, returns and audits
`starter_fund_id`), `public.checkout_giving_config` (requires
`public_visibility <> 'hidden'` and returns `f.name` for single-target
non-missionary funds), `tenant_guard.begin_line_gift` (`FOR KEY SHARE` fund
lock and `hidden` refusal), `tenant_guard.check_signed_in_repeat_gift`
(matching `hidden` and closed fund refusal),
`tenant_guard.review_staged_gift_allocations` (R2 refusal of new closed/hidden
destinations while preserving intake funds), and
`tenant_guard.approve_and_post_staged_gift` (stamps org-only
`restriction_class` on `gift_receipt_facts.lines_snapshot`).
