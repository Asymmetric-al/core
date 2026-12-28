## AL-608 relationship graph

| Function                                                                                           | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.crm_support_edges(uuid, uuid, integer)`                                                   | INVOKER  | `postgres` (owner)                  |
| `private.crm_relationship_edges(uuid, uuid, integer)`                                              | INVOKER  | `postgres` (owner)                  |
| `public.crm_relationship_list(uuid, uuid, text, text[], text, text, boolean, text, text, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

`20270357473100_al608_relationship_graph.sql` gives staff one read path.
The function checks the active organization, staff assignment and
`admin.crm.manage` before looking up either party. Support also requires
`contributions.view_detail` and a party filter. The last argument of each
private reader lets an unfiltered first page stop after enough visible pairs.
The guard receives no additional privileges.
