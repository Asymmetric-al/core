## AL-2683 · Operator support access

| Function                                             | Security | EXECUTE grantees (exact)                                      |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------- |
| `platform.open_support_access(uuid, text, integer)`  | DEFINER  | `postgres` (owner), `authenticated`                           |
| `platform.end_support_access(uuid)`                  | DEFINER  | `postgres` (owner), `authenticated`                           |
| `platform.open_support_grants()`                     | DEFINER  | `postgres` (owner), `authenticated`                           |
| `public.open_support_access(uuid, text, integer)`    | INVOKER  | `postgres` (owner), `authenticated`                           |
| `public.end_support_access(uuid)`                    | INVOKER  | `postgres` (owner), `authenticated`                           |
| `public.open_support_grants()`                       | INVOKER  | `postgres` (owner), `authenticated`                           |
| `private.support_grant_state(authz.support_grants)`  | INVOKER  | `postgres` (owner)                                            |
| `private.support_grant_json(authz.support_grants)`   | INVOKER  | `postgres` (owner)                                            |
| `authz.request_support_grant()`                      | DEFINER  | `postgres` (owner), `authenticated`, `service_role`           |
| `authz.support_grant_selected()`                     | INVOKER  | `postgres` (owner), `authenticated`, `service_role`           |
| `authz.support_read()`                               | INVOKER  | `postgres` (owner), `authenticated`, `service_role`           |
| `authz.current_tenant_id()`                          | INVOKER  | `PUBLIC`, `postgres` (owner), `authenticated`, `service_role` |
| `public.current_support_access()`                    | INVOKER  | `postgres` (owner), `authenticated`                           |
| `public.tenant_support_access(uuid)`                 | DEFINER  | `postgres` (owner), `authenticated`                           |
| `tenant_guard.end_tenant_support_access(uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated`                       |
| `public.end_tenant_support_access(uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`                           |

Four migrations carry [ADR-0228](../../adr/0228-platform-operators-and-support-grants.md): `20270357366948_al2683_support_grants.sql`, `20270357366949_al2683_support_context.sql`, `20270357366950_al2683_support_reads.sql` and `20270357366951_al2683_support_visibility.sql`.

**Operators.** The three `platform` commands begin with `platform.require_operator()`, so each needs the operator list and a second factor (`aal2`). Only `open_support_access` creates a grant. It is for the caller alone, asks for a reason and lasts 1 to 60 minutes. The two `private` helpers run only inside functions of `postgres`.

**The request context.** `authz.request_support_grant()` is a definer because no request role may read `authz.support_grants`. It answers only the caller's own open grant, when the request names both the grant and its organization and that organization is active. `authz.current_tenant_id()` is replaced: it answers the grant's organization only when no membership resolved. Its owner, security and grants stay as they were; `PUBLIC` has no `USAGE` on `authz`, so `anon` still can't call it. `authz.support_read()` also asks for the second factor. The seven "operator support read" policies call it, and no write policy or command does.

**The organization.** `public.tenant_support_access` is a definer for the same reason as `request_support_grant()`. It answers only a tenant administrator of the request's own organization, and gives the operator's name but no email address or login ID. `tenant_guard.end_tenant_support_access` begins with `tenant_guard.begin_human_command`, then asks for a tenant administrator. It can end a grant of that organization and can't open, extend or reopen one.

**Tables.** No request role has a privilege on `authz.support_grants`. `tenant_guard` holds `SELECT` and `UPDATE (ended_at, ended_by)`, through the policy `tenant_guard_isolation`.
