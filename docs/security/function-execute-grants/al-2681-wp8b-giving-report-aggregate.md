## AL-2681 WP8b giving report aggregate

| Function                                                                              | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.giving_report_population(uuid, date, date)`                                  | INVOKER  | `postgres` (owner)                  |
| `private.giving_report_rows(uuid, text, date, date, text, boolean, boolean, boolean)` | INVOKER  | `postgres` (owner)                  |
| `public.staff_giving_report(text, date, date, jsonb, text, integer)`                  | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270189010000_al2681_giving_report_aggregate.sql` adds the staff giving report over one organization's gifts in a period. `private.giving_report_population` reads the period's settled legacy gifts, without those a posting links, and its posted gift lines with their current figures, one row per designated line. `private.giving_report_rows` masks, labels and groups that population for one slice. Both are new, owned by `postgres`, and revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. `public.staff_giving_report` returns one page of a slice with its totals and completeness. It resolves the caller's organization with `authz.current_tenant_id()` and refuses with `42501` unless the caller has staff read access and holds both `admin.reports.view` and `admin.crm.manage`. Only `authenticated` may execute it, and it is listed on `AUTHENTICATED_DEFINERS`. Its Down drops all three functions.
