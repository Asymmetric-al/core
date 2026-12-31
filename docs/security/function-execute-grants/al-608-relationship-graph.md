## AL-608 relationship graph

| Function                                                                                           | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.crm_giving_hidden(uuid, uuid)`                                                            | INVOKER  | `postgres` (owner)                  |
| `private.crm_support_edges(uuid, uuid, integer, text, text, text)`                                 | INVOKER  | `postgres` (owner)                  |
| `private.crm_relationship_edges(uuid, uuid, integer, text, text, text)`                            | INVOKER  | `postgres` (owner)                  |
| `public.crm_relationship_list(uuid, uuid, text, text[], text, text, boolean, text, text, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

`20270357366732_al608_relationship_graph.sql` gives staff one read path.
The function checks the active organization, staff assignment and
`admin.crm.manage` before looking up either party. Support also requires
`contributions.view_detail` and a party filter.
The private readers carry the cursor and search terms so only visible pairs fill a page.
The guard receives no additional privileges.
