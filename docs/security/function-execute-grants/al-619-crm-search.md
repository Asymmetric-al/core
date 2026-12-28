## AL-619 staff record search

| Function                                                       | Security | EXECUTE grantees (exact)                                            |
| -------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `authz.crm_search_fold(text)`                                  | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.crm_search_pairs(text)`                                 | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `private.crm_search_candidates(uuid,text,text[],text,integer)` | INVOKER  | `postgres` (owner)                                                  |
| `authz.crm_search_ids(uuid,text,integer)`                      | DEFINER  | `postgres` (owner), `authenticated`                                 |
| `public.search_crm_records(uuid,text,integer)`                 | INVOKER  | `postgres` (owner), `authenticated`                                 |

`20270357475110_al619_search.sql` adds two immutable index functions that read only their arguments. The ID lookup checks the selected organization, staff assignment and `admin.crm.manage` before running the private query. This lets the planner use trigram indexes for operators it cannot push through row policies. The public reader joins the IDs under the caller's policies and returns the staff label and match source.
