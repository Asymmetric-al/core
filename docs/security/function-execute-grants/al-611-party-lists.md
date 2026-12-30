## AL-611 staff party lists

| Function                                   | Security | EXECUTE grantees (exact)            |
| ------------------------------------------ | -------- | ----------------------------------- |
| `authz.staff_named_merges(uuid)`           | INVOKER  | `postgres` (owner), `authenticated` |
| `authz.staff_party_phone(text,text,text)`  | INVOKER  | `postgres` (owner), `authenticated` |
| `public.crm_party_rows(uuid,text,boolean)` | INVOKER  | `postgres` (owner), `authenticated` |
| `public.crm_party_facets(uuid,text,text)`  | INVOKER  | `postgres` (owner), `authenticated` |

`20270357474000_al611_party_lists.sql` adds the list and its scoped facet options. Both use the caller's row policies. The list requires a staff assignment with `admin.crm.manage` in the requested tenant. Facets read only the list projection. The merge reader requires the same tenant, staff assignment and capability as the list. The phone function trims and selects among its arguments.
