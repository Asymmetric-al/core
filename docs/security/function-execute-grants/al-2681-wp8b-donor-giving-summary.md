## AL-2681 WP8b donor giving summary

| Function                                              | Security | EXECUTE grantees (exact) |
| ----------------------------------------------------- | -------- | ------------------------ |
| `private.compute_donor_giving_snapshot(uuid, uuid[])` | INVOKER  | `postgres` (owner)       |
| `private.rebuild_donor_giving(uuid, uuid, integer)`   | INVOKER  | `postgres` (owner)       |

Migration `20270183010000_al2681_donor_giving_summary.sql` adds the private table `private.donor_giving`, which holds one organization's giving per donor and currency, together with the reducer that computes those figures for named donors from the effective posted ledger, and the rebuild that pages one organization's donors by key, locks their rows and replaces them from the reducer. Both functions are new, owned by `postgres` and revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. The table is revoked from the same roles, with row security enabled and forced and no policy.
