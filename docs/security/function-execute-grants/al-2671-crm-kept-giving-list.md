## AL-2671 CRM people list: kept giving order and one-page search

| Function                                                                                                       | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.crm_donors_by_giving(uuid, text, boolean, integer, text, uuid, text, text[], text[], text[], boolean)` | INVOKER  | `postgres` (owner), `authenticated` |
| `public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid)`                                       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_donor_rows(uuid, text)`                                                                            | INVOKER  | `postgres` (owner), `authenticated` |
| `private.record_crm_donor_giving(uuid)`                                                                        | INVOKER  | `postgres` (owner)                  |
| `private.refresh_crm_donor_giving(uuid, uuid[])`                                                               | INVOKER  | `postgres` (owner)                  |
| `private.crm_donor_giving_figures(uuid, uuid[])`                                                               | INVOKER  | `postgres` (owner)                  |
| `private.crm_donor_last_designated_on(uuid, uuid, text, boolean)`                                              | INVOKER  | `postgres` (owner)                  |
| `private.crm_donor_giving_after_donor_giving()`                                                                | DEFINER  | `postgres` (owner)                  |
| `private.crm_donor_giving_after_donors()`                                                                      | DEFINER  | `postgres` (owner)                  |
| `private.crm_donor_giving_after_donor_update()`                                                                | DEFINER  | `postgres` (owner)                  |

Migration `20270271010000_al2671_crm_kept_giving_list.sql` adds all ten and replaces none. The CRM list reads a page in lifetime-given or last-gift order through `public.crm_donors_by_giving`, and a search or portal filter in any other order through `public.crm_donor_rows`; both run under the caller's own row security. `public.crm_donor_giving_keys` is a definer because request roles cannot read `private.crm_donor_giving`: it takes the organization and the staff check from the request, returns person keys and the two figures only, and leaves anonymous giving out for every staff role except finance and the tenant administrator, as `public.posted_gift_effective_lines_for_staff` does. The three trigger functions are definers so that a write to `private.donor_giving` or `public.donors` by any role refreshes the kept rows. `public.crm_donors_list` and `public.search_crm_donors` keep their grants for the running release and for organizations whose rows are not recorded complete.
