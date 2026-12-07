## Functions added by AL-2671 (N2 part 3, public Site identity and default-off credit)

| Function                                                     | Security | EXECUTE grantees (exact)                                    |
| ------------------------------------------------------------ | -------- | ----------------------------------------------------------- |
| `tenant_guard.set_site_identity(uuid, uuid, text, boolean)`  | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `public.set_site_identity(uuid, uuid, text, boolean)`        | INVOKER  | `postgres` (owner), `authenticated`                         |
| `public.admit_public_request(text, text)` (recreated in txn) | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.read_public_site(text)` (recreated in txn)           | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20270116010000_n2_3_public_site_identity.sql` adds `tenant_guard.set_site_identity(uuid, uuid, text, boolean)` and its `public.set_site_identity` INVOKER wrapper to update a Site's public `name` and default-off `footer_credit` under `tenant_guard.begin_human_command(p_tenant_id, 'sites.manage')` with column-scoped `GRANT UPDATE (name, footer_credit) ON public.sites TO tenant_guard` (no client or `service_role` write grants) and audit logging. It restates `tenant_guard.tenant_site_settings(uuid)` in place to project `footer_credit`, and drops and recreates `public.admit_public_request(text, text)` and `public.read_public_site(text)` in one transaction with added `site_id`, `generation`, and `footer_credit` columns, keeping their exact `postgres` ownership, `STABLE SECURITY DEFINER SET search_path = ''` marks, and `anon`/`authenticated`/`service_role` `EXECUTE` grants.
