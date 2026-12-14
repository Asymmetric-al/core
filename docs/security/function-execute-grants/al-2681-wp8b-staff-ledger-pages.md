## AL-2681 WP8b staff and tenant posted-ledger line pages

| Function                                                                                                           | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------------------ | -------- | ----------------------------------- |
| `private.tenant_posted_lines_page_rows(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer, boolean)` | INVOKER  | `postgres` (owner)                  |
| `private.tenant_posted_lines_page(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer)`               | INVOKER  | `postgres` (owner)                  |
| `public.staff_posted_lines_page(uuid, uuid, uuid, date, date, date, uuid, integer, integer)`                       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date)`                                       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)`                                | DEFINER  | `postgres` (owner), `service_role`  |

Migration `20270182010000_al2681_staff_ledger_pages.sql` adds the keyset posted-ledger line page functions (`private.tenant_posted_lines_page`, its owner-only internal helper `private.tenant_posted_lines_page_rows`, and the authenticated staff wrapper `public.staff_posted_lines_page`) and upgrades the internals of `public.posted_gift_effective_lines_for_staff` and `public.posted_gift_effective_lines_for_tenant` to PL/pgSQL with `plan_cache_mode = force_custom_plan` and a deterministic final `line_number` tiebreaker. `public.staff_posted_lines_page` checks `authz.current_tenant_id()` and `authz.staff_read()` (raising `42501` when absent or unauthorized), is executable by `authenticated` alone, and is listed on `AUTHENTICATED_DEFINERS`. Both private page functions revoke all privileges from `PUBLIC`, `anon`, `authenticated`, `service_role`, and `tenant_guard`. Both replaced readers keep their exact signatures, owners, and grants.
