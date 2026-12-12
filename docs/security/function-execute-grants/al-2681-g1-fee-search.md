## AL-2681 G1 giving fee and donor search

| Function                                 | Security | EXECUTE grantees (exact)            |
| ---------------------------------------- | -------- | ----------------------------------- |
| `private.refund_fee_balance(uuid, uuid)` | INVOKER  | `postgres` (owner)                  |
| `public.search_crm_donors(uuid, text)`   | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270173010000_al2681_g1_fee_search.sql` adds the gift key to the fee entry lookup and builds the donor search pattern once per call. Both functions keep their existing owners, caller checks and grants.
