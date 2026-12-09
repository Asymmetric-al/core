## AL-2677 Audit C1 — portal projection, correctness and GraphQL containment

| Function                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------- | -------- | --------------------------------------- |
| `public.worker_is_publishable(public.missionaries)`         | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.update_missionary_partner(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.missionary_own_partners(uuid[], integer, integer)`  | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.update_donor_portal_profile(uuid, jsonb, jsonb)`    | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_legacy_adjustments(uuid[])`          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_giving_years()`                           | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `supabase/migrations/20270141010000_audit_c1_portal_correctness.sql` is expand-only. It replaces three functions in place with the same signatures, owners and grants: `tenant_guard.update_missionary_partner` writes only the partner fields the field-policy manifest lets a missionary edit and ignores the others, `public.missionary_own_partners` returns NULL for the donor columns the field-policy manifest denies on the missionary surface and reads `has_active_pledge` from live pledges to the worker, and `public.update_donor_portal_profile` saves profile, donor fields and the donor photo in one command (it calls `public.set_donor_avatar` as its owner, so that function's grants do not change). It adds three readers: `public.worker_is_publishable(public.missionaries)`, a computed column only the service key may call, which the GraphQL route filters on so `do_not_publish`, restricted and high-risk workers never leave it; `public.missionary_own_legacy_adjustments(uuid[])`, the applied corrections on the calling worker's own legacy gifts with only the money facts (no reason, actor, source surface or line memo, and another worker's id as null); and `public.donor_own_giving_years()`, every year the calling donor gave in. No standing function's EXECUTE grants changed.
