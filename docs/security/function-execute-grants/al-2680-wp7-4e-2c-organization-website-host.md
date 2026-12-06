## Functions added by AL-2680 (WP7 piece 4e-2 Cut 3, organization website host)

| Function                             | Security | EXECUTE grantees (exact)            |
| ------------------------------------ | -------- | ----------------------------------- |
| `public.organization_website_host()` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270107010000_wp7_4e_2c_organization_website_host.sql` adds one `postgres`-owned STABLE definer with an empty search path. `public.organization_website_host()` returns `(host text)` for the default Site's `primary_domain` of the caller's currently active organization (`authz.current_tenant_id()`), only while that host is bound to that default Site and `public.admit_public_request(primary_domain, NULL)` admits it for that organization; no row otherwise. It takes no tenant argument, revokes `PUBLIC`, `anon`, `authenticated`, and `service_role` by name before granting `authenticated` alone, is listed on `AUTHENTICATED_DEFINERS` in `scripts/verify/tenant-rls-catalog.mjs`, and adds no service-role client site or `anon` grant.
