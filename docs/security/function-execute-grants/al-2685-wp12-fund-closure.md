## AL-2685 WP12 organization fund closure

| Function                                     | Security | EXECUTE grantees (exact) |
| -------------------------------------------- | -------- | ------------------------ |
| `private.require_settled_fund_commitments()` | INVOKER  | `postgres` (owner)       |

Migration `20270235020000_wp12_fund_closure.sql` adds a trigger on organization
fund closure. It checks the fund's monthly commitments under the existing
command's tenant scope. No caller receives a new grant. The monthly intake
lock in `20270235010000_wp12_intake.sql` leaves its execution grants unchanged.
