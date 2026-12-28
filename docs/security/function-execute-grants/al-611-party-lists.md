## AL-611 staff party lists

| Function                                  | Security | EXECUTE grantees (exact)            |
| ----------------------------------------- | -------- | ----------------------------------- |
| `public.crm_party_rows(uuid,text)`        | INVOKER  | `postgres` (owner), `authenticated` |
| `public.crm_party_facets(uuid,text,text)` | INVOKER  | `postgres` (owner), `authenticated` |

`20270357474000_al611_party_lists.sql` adds the list and its scoped facet options. Both use the caller's row policies. The list requires a staff assignment with `admin.crm.manage` in the requested tenant. Facets read only the list projection.
