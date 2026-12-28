## AL-625 CRM commitment names

| Function                                                                                                | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_pledge_givers(uuid)`                                                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)` | INVOKER  | `postgres` (owner), `authenticated` |

`20270357475160_al625_commitment_names.sql` replaces both functions in place with the same signatures, owner and EXECUTE grants.

- `public.staff_pledge_givers(uuid)` (added by `al-3552-staff-gift-givers.md`): the no-argument form used by `crm_relationships_page` now requires `contributions.view_detail` and withholds pledges whose giver is protected under `private.crm_giving_hidden` (covering direct protection, merge chains, and protection in another organization through a shared login). The form called with a donor ID stays unchanged.
- `public.crm_relationships_page(...)`: inner-joins `staff_pledge_givers()`, follows party visibility through merges when naming givers, gives `donorId` only when a giver is named, and renders commitments of unnamed givers anonymously.
