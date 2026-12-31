## AL-609 derived display roles

| Function                               | Security | EXECUTE grantees (exact)            |
| -------------------------------------- | -------- | ----------------------------------- |
| `public.crm_derived_roles(uuid, uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

`20270357366733_al609_derived_roles.sql` checks the signed-in staff assignment, tenant and `admin.crm.manage` before looking up one party. The function reads membership and ledger facts that staff cannot query directly. Giving also requires `contributions.view_detail`. The guard receives no grants.
