## Functions changed by AL-2681 (contribution grid filters and staff search)

| Function                                                      | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_filtered_contributions(uuid[], uuid[], text[])` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.search_crm_donors(uuid, text)`                        | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270221010000_al2681_contribution_grid_filters_and_search.sql` adds `public.staff_filtered_contributions(uuid[], uuid[], text[])` to filter Mission Control's contributions list by effective designations (including posted adjustments and line-based gifts) and normalized staged receipt status within `authz.current_tenant_id()` (raising `42501` without an active staff assignment holding `admin.gifts.manage`), and updates `public.search_crm_donors(uuid, text)` to escape `\`, `%`, and `_` in SQL while preserving its owner, invoker mode, caller checks, and exact grants.
