## Functions added by AL-2676 (WP3a2b, tenant lifecycle status command)

| Function                                     | Security | EXECUTE grantees (exact)            |
| -------------------------------------------- | -------- | ----------------------------------- |
| `platform.set_tenant_status(uuid,text,text)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.set_tenant_status(uuid,text,text)`   | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270139010000_wp3a2b_set_tenant_status.sql` introduces `platform.set_tenant_status(uuid, text, text)` and its `public.set_tenant_status(uuid, text, text)` Data API wrapper so verified `aal2` platform operators can suspend, reactivate, and close organizations with audited transitions and active-obligation closure guards. Both routines are owned by `postgres`, set an empty `search_path`, revoke `EXECUTE` from `PUBLIC`, `anon`, `authenticated`, and `service_role` by name, and grant `EXECUTE` to `authenticated` only.
