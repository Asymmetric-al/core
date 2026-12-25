# Tenant read floor: missionaries, funds, follows, assets, campaigns (#2312)

None of these five tables is public. Before #2312, the public anon key could read every row of every tenant through `USING (true)` policies. Migration: `supabase/migrations/20261025120800_close_public_reads_tenant_scope.sql`.

## Rulings

- **Blake's ruling (Oct 24, 2026):** none of `missionaries`, `funds`, `follows`, `assets` or `campaigns` is meant to be publicly readable. Every anon and `USING (true)` read is removed, on both the live and the develop policy names, anon loses SELECT, and reads are tenant-scoped only.
- **Samson's `follows` ruling (Oct 24, 2026, #2298 OQ2):** `follows` is narrowed to the follower's own rows plus tenant staff, because other donors' follows reveal donor relationships. Donors reading `missionaries`, `funds` and `campaigns` in their own tenant is accepted as donor-facing content.
- **`assets` flag (for Blake):** `assets` gets the plain tenant floor, so upload metadata is readable by every tenant member once #2298 wires the tenant context. Accepted and flagged; narrowing it needs its own ruling.

Re-opening any of these reads, or making any part of them public, needs a new ruling from Blake.

**Since the second release of WP2b (AL-2675, 19 November 2026).** The policies below keep their names and gain a class term (`supabase/migrations/20261119135300_request_tenant_policies.sql`; `docs/security/tenant-policy-activation-review.md`). `funds`, `campaigns` and `assets` are staff-only: the plan's owner table keeps donor-class reads of funds and campaigns "staff-only until" decided, and the coordinator ruled the same for `assets` (activation review, Q2). A donor or missionary assignment reads none of the three in this release; a package that needs such a read brings the column list to the owner. `follows` admits its own rows under a donor assignment, or staff. The missionary's own key read names the request's tenant and needs a missionary assignment.

## What the migration replaces

| Table          | Legacy policy (dropped)                       | New policy (`TO authenticated`, `FOR SELECT`) |
| -------------- | --------------------------------------------- | --------------------------------------------- |
| `missionaries` | `tanstack browser read` (live: `public read`) | `tenant scoped read`                          |
| `funds`        | `tanstack browser read` (live: `public read`) | `tenant scoped read`                          |
| `follows`      | `tanstack browser read` (live: `public read`) | `tenant scoped own or staff read`             |
| `assets`       | `tanstack browser read` (live: `public read`) | `tenant scoped read`                          |
| `campaigns`    | `public read`                                 | `tenant scoped read`                          |

`public read` comes from `20260216153000_demo_readonly_rls.sql` and is what hosted projects carry today. `tanstack browser read` comes from `20260625002117_canonical_tanstack_db_realtime_rls.sql` and is develop's state for four tables. Neither legacy migration is edited.

## Grant matrix (all five tables)

| Role            | Table privileges                    |
| --------------- | ----------------------------------- |
| `anon`          | none                                |
| `PUBLIC`        | none                                |
| `authenticated` | `SELECT` only                       |
| `service_role`  | unchanged (every product read path) |

`REVOKE ALL ... FROM PUBLIC, anon, authenticated` runs before the `GRANT SELECT`, so hosted default privileges and any column-level privileges are cleared as well. RLS stays enabled and forced on all five (#2251, `20261025070000_force_rls_tenant_tables.sql`); this migration adds no FORCE statement.

## Policy shapes

As written by #2312. Since the second release of WP2b each policy reads, as whole sub-selects (record D-25):

```sql
-- funds, assets, campaigns (tenant scoped read)
tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')))
-- follows (tenant scoped own or staff read)
tenant_id = (SELECT authz.current_tenant_id())
AND ((SELECT authz.assignment_is('staff'))
     OR ((SELECT authz.assignment_is('donor'))
         AND donor_id IN (SELECT d.id FROM public.donors AS d
                           WHERE d.profile_id IN (SELECT authz.caller_profile_ids()))))
-- missionaries (missionaries own row key read, #2364)
tenant_id = (SELECT authz.current_tenant_id())
AND (SELECT authz.assignment_is('missionary'))
AND profile_id IN (SELECT authz.caller_profile_ids())
```

The #2312 shapes, which the static acceptance suite checks against that migration's text:

`missionaries`, `funds`, `assets`, `campaigns` (`tenant scoped read`):

```sql
tenant_id IS NOT NULL AND tenant_id = (SELECT authz.current_tenant_id())
```

`follows` (`tenant scoped own or staff read`): the same tenant floor AND (own OR staff).

```sql
tenant_id IS NOT NULL AND tenant_id = (SELECT authz.current_tenant_id())
AND (
  EXISTS (
    SELECT 1 FROM public.donors d JOIN public.profiles p ON p.id = d.profile_id
    WHERE d.id = follows.donor_id
      AND d.tenant_id = follows.tenant_id
      AND (p.user_id = (SELECT auth.uid()) OR p.id = (SELECT auth.uid()))
  )
  OR (SELECT authz.has_staff_membership(follows.tenant_id, NULL::authz.staff_role[]))
)
```

- **Own:** the caller is the follower. The row's `donor_id` is a `donors` row in the same tenant whose profile belongs to `auth.uid()`, by `user_id` or by `id`, as in every existing owner policy. A donor row in another tenant never owns a follow.
- **Staff:** an active `staff` membership in the row's tenant, any staff role (`authz.has_staff_membership`, `SECURITY DEFINER`).
- **Not an owner:** the followed missionary (`follows.missionary_id`, a profile id). Missionary follower lists are served by the admin client.
- **Dependency:** the own term reads `donors` and `profiles` as the caller. It relies on the owner branch of `"donors owner or staff select"` and on `"profiles select own authenticated"` (both `20260625002117`), and on `authenticated` keeping SELECT on both tables. Narrowing either policy breaks the own term. Since `20270324010000` (AL-2671) the own term instead calls `authz.caller_donor_ids()`, which returns the donors of the request's tenant the caller is linked to in `account_links`.

NULL-tenant rows are hidden from every user JWT. With no tenant context, or one that does not resolve to a live row of the caller's, `authz.current_tenant_id()` is NULL and nothing matches. A malformed tenant header (anything but a hyphenated UUID) is not read as none: it raises `22P02` wherever a policy evaluates the lookup, and only where no lookup runs (an empty scan) does the read come back empty.

## Who reads these tables

Every product read goes through the service-role admin client and is unchanged. The TanStack collections for these tables (including `followsCollection`) are defined but nothing instantiates them. The only anon reader was `scripts/supabase-env-smoke.mjs`; its anon probe of `campaigns` now expects permission denied (42501) and fails when rows come back.

Signed-in reads follow `authz.current_tenant_id()`. Since the second release of WP2b (AL-2675) it no longer reads the JWT `app_metadata.tenant_id` claim: it returns the tenant the request's `x-asym-tenant` header names, when the request's one assignment resolves there (the row `x-asym-assignment` names, or the caller's one live row), and NULL when the header is missing or blank or the assignment does not resolve. A request that names no tenant reads nothing through these policies. A malformed header raises `22P02` where a policy evaluates the lookup, rather than reading as NULL. This is the repoint #2298 planned, carried by a request header in place of a GUC.

**Realtime:** since the second release of WP2b no tenant table is in `supabase_realtime`, `funds` included (plan 5.2): a subscription would need a read policy that ignores the active tenant. The catalog gate fails a published tenant table.

## `posts`, the post tables and `locations`: no anonymous read, and `locations` read only by staff of its own organization (AL-2680, AL-2677)

Since WP7 part 4b (`supabase/migrations/20261208010000_wp7_4b_anon_reads_closed.sql`, audit NA-06) `anon` holds no privilege on `posts`, `post_comments`, `post_fires`, `post_likes`, `post_prayers` or `locations`, on the tables or on their columns, and no policy on them reaches `anon`: a read or a write is refused with `42501`, not answered empty. Signed-in readers keep what they read of the post tables. On `locations` the same migration revoked every privilege `authenticated` held and dropped `tanstack browser read`, its one policy, which let a signed-in member of any organization read every published location of every other one.

WP4b Wave 3 (`supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql`, AL-2677) gives the signed-in read back, held to staff of the row's own organization. `authenticated` holds `SELECT` on `locations` and no write privilege, and one policy reaches it, `locations staff tenant select` (`FOR SELECT TO authenticated`): a row is visible only when its `tenant_id` is the request's tenant (`authz.current_tenant_id()`) and the request's assignment is a staff one (`authz.staff_read()`). A staff member reads every column of every location of the organization the request names, published or not; a donor or a worker, staff of another organization, and a request that names no organization read no rows (an empty answer, not `42501`). Row security is enabled and forced, and `anon` still holds nothing. `service_role` keeps `SELECT` and holds no write on `locations`; no application code reads it through the admin client any more. Mission Control reads locations through `/api/admin/locations` (`packages/api/src/admin/locations/index.ts`), behind the `admin.dashboard.access` capability, on the caller's own token under that policy, with a tenant filter as well. Writes go through `public.upsert_admin_location` and `public.delete_admin_location`, invoker wrappers `authenticated` may execute, which call the `SECURITY DEFINER` commands of the same name in `tenant_guard`: they share-lock the caller's live assignment, refuse it with `42501` unless it holds `admin.dashboard.access`, and write as `tenant_guard`, whose `SELECT`, `INSERT`, `UPDATE` and `DELETE` on `locations` the `tenant_guard_isolation` policy keeps to `tenant_guard.current_tenant_id()`. No reviewed exception remains for `locations` in `docs/security/tenant-policy-exceptions.json`: the staff policy carries the request's tenant itself, so the catalog gate proves it without one.

Before it, WP7 pull request 1 (`supabase/migrations/20261127070000_wp7_1_review.sql`) had given `anon` eighteen columns of `posts` under `posts anonymous approved read`, and the four post tables an anonymous read of the rows of such a post. The migration's header holds the Down that restores them.

`anon` reads one relation in `public`, `currency_metadata`, which holds no tenant: its six columns, each classified `public` and exactly `v--` on the public surface (visible, not editable, not exportable) in `docs/security/field-policies/manifest.json`. The field-policy census fails any column `anon` may select that the manifest does not classify so, and a catalog read that gives no list of those columns (`ANON_READ`).

## Gifts, pledges and activity: direct reads for staff, gated readers for everyone else (AL-2671)

`supabase/migrations/20270323010000_al2671_narrow_unused_direct_table_reads.sql` and `supabase/migrations/20270357399000_al2671_close_direct_reads.sql` remove the direct-table read branches the gated readers replaced and align column grants with those readers. Row security, the tenant condition and the policy names are unchanged.

| Table                 | Who reads it directly         | Columns `authenticated` is not granted                                                                                                 |
| --------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `donors`              | staff of the request's tenant | `stripe_customer_id`                                                                                                                   |
| `donations`           | staff of the request's tenant | `donor_id`, `pledge_id`, `provider_account_ref`, `stripe_charge_id`, `stripe_payment_intent_id`, `stripe_refund_ids`                   |
| `donor_activities`    | staff of the request's tenant | `donor_id`                                                                                                                             |
| `donor_pledges`       | staff of the request's tenant | `donor_id`, `payment_method`, `stripe_payment_method_id`, `stripe_subscription_id`                                                     |
| `posted_gifts`        | staff of the request's tenant | `donor_id`                                                                                                                             |
| `posted_gift_entries` | staff of the request's tenant | `entry_kind`, `entry_reason`, `source_key`, `actor_user_id`, `actor_assignment_id`                                                     |
| `gift_receipt_facts`  | staff of the request's tenant | `donor_id`, `donor_legal_name`, `donor_address`, `fact_reason`, and the facts only the receipt file states (its lines and its grounds) |
| `email_send_logs`     | staff of the request's tenant | `recipient_id`, `recipient_kind`, and every column its readers do not need                                                             |

- **Donors** read their profile and giving through `public.donor_own_*`, and **missionaries** read partners, pledges, gifts and activity through `public.missionary_own_*`. **Staff** read a gift's giver, its agreement and its payment references through the gated `public.staff_*` readers.
- **Column grants:** each of these tables grants a column list, not the table, because a table grant overrides a column revoke. A column added to one of them needs its own `GRANT SELECT (<column>)` to be read on a session. `select *` is refused with `42501`.
- **Gates:** the catalog gate holds both halves (`LOCKED_READ_COLUMNS` and `STAFF_ONLY_READS` in `scripts/verify/tenant-rls-catalog.mjs`), and `tests/unit/api-contract/locked-column-reads.test.ts` fails when code in `apps` or `packages` names one of the columns on any client but the service key.

## Live names and the pre-assert

The migration drops the legacy policies by the names it finds in `pg_policies`, never with `IF EXISTS`. Before dropping, a pre-assert checks each table: at least one policy, and every policy is `public read` or `tanstack browser read`, `SELECT`, qual `true`, no `WITH CHECK`, roles within `{anon, authenticated}`. Anything else (an extra policy, a missing policy, another command or role) raises, naming the table and what it found. The deploy stops and Samson rules; the accepted set is never widened silently.

The post-assert raises unless each table has exactly its one new policy, anon and `PUBLIC` hold nothing, `authenticated` holds exactly `SELECT`, no column-level privileges remain, and RLS is enabled and forced.

## Forward rule

No later migration may create a policy on these five tables `TO anon`, `TO public` or `USING (true)`, or grant any of them to `anon`. The #2312 static acceptance test enforces this on every migration above `20261025120800`.

## Deploy order

Production is behind develop. Apply the backlog first, as its own deploy: every develop migration below `20261025120800`, in version order, from a develop commit before #2312's merge. That backlog runs `20260625002117`, which re-opens `USING (true)` for anon on four of these tables, so this migration follows promptly. Then take the read-only preflight (applied versions, policies, privileges, realtime publication) and keep the policy and privilege rows as the rollback record. Then deploy `20261025120800` by the normal in-order migration deploy.

Never apply this migration before the backlog: a later run of `20260625002117` would recreate `USING (true)` and the anon grant. On the development project, reconcile its out-of-order versions first so the backlog neither re-runs nor skips files by number.

## Down

Forward-fix is preferred. A rollback re-opens the exposure and runs only on Blake's explicit call: drop the five new policies, then restore the grants and policies recorded in the preflight taken after the backlog deploy, by their recorded names. Never re-run or revert backlog migrations as part of the rollback.
