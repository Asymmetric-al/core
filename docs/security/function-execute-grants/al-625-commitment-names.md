## AL-625 CRM commitment names

| Function                                                                                                | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)` | INVOKER  | `postgres` (owner), `authenticated` |

`20270357475160_al625_commitment_names.sql` replaces the function in place.
The reader follows the party’s visibility through merges when naming a giver.
The signature, owner and EXECUTE grants stay the same.
