# donor_feed_preferences: own-row RLS (#2260)

`GET` and `POST /api/donor/feed-preferences` (`packages/api/src/feed-preferences/index.ts`) run with the signed-in user's session client, which sends the request's tenant and assignment headers. The database decides which rows a signed-in donor can read or save, not the route. The policies come from `supabase/migrations/20261025120000_donor_feed_preferences_own_rows.sql`; `20261119135300_request_tenant_policies.sql` and `20261125050100_parties_account_links_and_own_rows.sql` rewrote their predicate.

## Grant matrix

| Role            | Table privileges                                                              |
| --------------- | ----------------------------------------------------------------------------- |
| `anon`          | none                                                                          |
| `authenticated` | `SELECT, INSERT, UPDATE` (no `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`) |
| `service_role`  | unchanged (the donor portal does not read as this role)                       |
| `PUBLIC`        | none                                                                          |

No column-level grant exists for `anon` or `authenticated`. There is no `DELETE` grant or handler: a donor resets by posting the defaults.

## The own-row predicate

All three policies (`donor_feed_preferences_own_select`, `_own_insert`, `_own_update`, each `TO authenticated`) use the same predicate. The UPDATE policy uses it as both `USING` and `WITH CHECK`, so a row cannot be moved to another tenant or donor.

```sql
tenant_id = (SELECT authz.current_tenant_id())
AND (SELECT authz.assignment_is('donor'))
AND donor_id IN (
  SELECT d.id FROM public.donors AS d
  WHERE d.tenant_id = (SELECT authz.current_tenant_id())
    AND d.party_id IN (
      SELECT al.party_id FROM public.account_links AS al
      WHERE al.tenant_id = (SELECT authz.current_tenant_id())
        AND al.user_id = (SELECT authz.current_user_id())
    )
)
```

- `tenant_id = authz.current_tenant_id()` keeps every row in the tenant the request's `x-asym-tenant` header names. The function reads no token claim. It returns NULL unless the caller's assignment resolves in that tenant, so otherwise nothing matches.
- `authz.assignment_is('donor')` admits only a request made under a donor assignment. A staff assignment does not count.
- `donor_id IN (...)` ties the row to a real donor record, and `d.tenant_id = authz.current_tenant_id()` stops a row pointing at a donor from another tenant.
- The `account_links` lookup makes the donor the caller's own: the donor's Party is linked to the caller's login in that tenant. `authz.current_user_id()` is `auth.uid()`.

## Threat model

- A donor cannot read, update or insert another donor's row in the same tenant.
- A donor cannot see a cross-tenant row, even when filtering on that tenant.
- A donor cannot insert a row into another tenant, or for a donor in another tenant, and cannot update their own row to another tenant or donor (42501, `WITH CHECK`).
- A tenant claim in the token has no effect. With a tenant header that names a tenant where the caller has no live assignment, a donor reads nothing and cannot insert.
- With no tenant header, a donor reads nothing, updates nothing and cannot insert. A header that is not a UUID admits nothing either (see Tenant source below).
- Staff in the tenant get no rows through this table. A staff member who also gives reaches their own row only under their donor assignment.
- `anon` cannot SELECT, INSERT, UPDATE or DELETE (42501).
- `authenticated` cannot DELETE or TRUNCATE (42501).

The route applies the same rules first. It takes the tenant from the resolved request context, not from a token claim (403 `Tenant context required` when there is none), and requires the donor role (403 `Forbidden`). It finds the donor with `public.donor_own_feed_context()`, by account link in that tenant, not by email (403 when the database refuses the caller; 409 on more than one donor, nothing written). With no donor record, `GET` returns the defaults and `POST` returns 404. It returns 500 when the read fails, instead of silently returning defaults.

## Hosted default privileges

Hosted Supabase grants ALL on new `public` tables to `anon` and `authenticated` through default privileges. CI does not emulate those default grants. So the migration first runs `REVOKE ALL ... FROM PUBLIC, anon, authenticated` (which also clears column grants) and then grants `SELECT, INSERT, UPDATE` to `authenticated`. Its postcondition raises unless exactly the three policies exist, `anon` holds nothing and `authenticated` holds exactly those three. The real-stack acceptance test emulates the hosted grants in a rolled-back transaction and re-runs the migration.

## Dependencies: #2251 and #668

- **#2251** enables and forces RLS on the table. The migration's precondition raises unless both flags are set. This change removes the table from `docs/security/rls-deny-by-default-exceptions.json`, because the table now has policies.
- **Tenant source:** since the second release of WP2b (AL-2675, `20261119135300_request_tenant_policies.sql`), `authz.current_tenant_id()` reads no token claim. It returns the tenant the request's `x-asym-tenant` header names, when the request's one assignment resolves there. The three policies were rewritten in the same migration: the tenant condition, a donor assignment (`(SELECT authz.assignment_is('donor'))`), and the caller's own donor record in that tenant, found then by profile (`d.profile_id IN (SELECT authz.caller_profile_ids())`) and since WP5 (AL-2678, `20261125050100_parties_account_links_and_own_rows.sql`) by account link, each lookup a whole sub-select (council R11). So a staff member who also gives reads and writes their preferences only under their donor assignment. A malformed tenant header raises `22P02` wherever a policy's lookup runs; where it never runs, because the table holds no row the filter could return, the answer is empty and not an error (council R13). Either way nothing is admitted.
- **#668** planned the same repoint through a request GUC; WP2b carried it by the request header instead.

## Down

Run by hand. It touches no data.

1. `DROP POLICY IF EXISTS` on `donor_feed_preferences_own_select`, `donor_feed_preferences_own_insert` and `donor_feed_preferences_own_update`.
2. `REVOKE ALL ON TABLE public.donor_feed_preferences FROM PUBLIC, anon, authenticated;` (`service_role` is untouched).
3. Re-add the `donor_feed_preferences` entry (`service_role_needed`) to `docs/security/rls-deny-by-default-exceptions.json`, or the RLS catalog gate fails on a tenant table with no policy that is not listed.
