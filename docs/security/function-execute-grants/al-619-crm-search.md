## AL-619 CRM record search

| Function                                                              | Security | EXECUTE grantees (exact)                                            |
| --------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `authz.crm_search_fold(text)`                                         | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.crm_search_name_keys(text)`                                    | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.crm_search_pairs(text)`                                        | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.staff_party_name(text,text,text)`                              | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.staff_party_phone(text,text,text)`                             | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `private.crm_search_candidates(uuid,text,text[],text,integer,uuid[])` | INVOKER  | `postgres` (owner)                                                  |
| `authz.crm_search_ids(uuid,text,integer,uuid[])`                      | DEFINER  | `postgres` (owner), `authenticated`                                 |
| `public.search_crm_records(uuid,text,integer,uuid[])`                 | INVOKER  | `postgres` (owner), `authenticated`                                 |

`20270357475110_al619_search.sql` adds three immutable index functions. Writers also need the existing staff name and phone rules to maintain index entries. The migration grants both to `service_role` and the phone rule to `tenant_guard`, which already has the name rule. All five read only their arguments. Rollback restores the previous grants after the indexes are gone.

The ID lookup checks the selected organization, staff assignment and `admin.crm.manage` before running the private query. This lets the planner use trigram indexes for operators it cannot push through row policies. The public reader joins the IDs under the caller's policies and returns the staff label and match source.
