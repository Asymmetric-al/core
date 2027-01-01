## AL-2683 WP10 the operators' list of organizations (FR-84)

| Function                                         | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------ | -------- | ----------------------------------- |
| `platform.operator_organizations(text, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.operator_organizations(text, integer)`   | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357366960_al2683_operator_organizations.sql` adds one platform command that only reads, and its Data API wrapper. After the shared operator check (on the operator list, a session at `aal2`) it returns the ID, name, slug and status of the organizations that match a search, and whether more match. It reads `public.tenants` only, never `public.audit_logs`, and returns no audit row, reason, actor, member or setting. No table privilege, policy or existing function changes.
