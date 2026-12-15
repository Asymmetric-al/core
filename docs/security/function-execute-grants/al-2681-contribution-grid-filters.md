## Functions changed by AL-2681 (contribution grid filters)

| Function                                                      | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_filtered_contributions(uuid[], uuid[], text[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270221010000_al2681_contribution_grid_filters_and_search.sql` adds `public.staff_filtered_contributions(uuid[], uuid[], text[])` to filter Mission Control's contributions list by effective designations (including posted adjustments and line-based gifts) and normalized staged receipt status within `authz.current_tenant_id()`. It raises `42501` unless the caller holds an active staff assignment with `admin.gifts.manage`. `PUBLIC`, `anon`, `service_role`, and `tenant_guard` hold no `EXECUTE`.
