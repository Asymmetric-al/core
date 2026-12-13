## AL-2681 WP8 posted contribution rows reader

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_posted_contribution_rows(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270163010000_wp8_staff_posted_contribution_rows.sql` adds the `postgres`-owned `STABLE`, `PARALLEL UNSAFE`, `SECURITY DEFINER` (`SET search_path = ''`) batched reader for posted line-based contributions so Mission Control Contributions Hub, CRM donor gift history, CRM timeline, and Contribution Detail share one authoritative posted projection without widening raw table grants or adding a service-role client to CRM. It revokes `PUBLIC`, `anon`, `authenticated`, and `service_role` by name, grants `EXECUTE` to `authenticated` alone, enforces `authz.staff_read()`, `admin.gifts.manage` or `admin.crm.manage`, a live `authz.request_assignment_id()`, tenant match against `authz.current_tenant_id()`, and batch cap `1..100`, and is registered in `AUTHENTICATED_DEFINERS` in `scripts/verify/tenant-rls-catalog.mjs`.
