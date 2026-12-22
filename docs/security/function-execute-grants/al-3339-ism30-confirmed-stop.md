## AL-3339 ISM30 confirmed stop

| Function                                    | Security | EXECUTE grantees (exact) |
| ------------------------------------------- | -------- | ------------------------ |
| `private.require_settled_recurring_gifts()` | INVOKER  | `postgres` (owner)       |

Migration `20270311100000_al3339_ism30_confirmed_stop.sql` updates the existing tenant-close trigger function. Closure retires an unsent stop parked by disconnection only when an applied cancellation event confirms the exact subscription on its original binding. A conflict with that cancellation in the same provider second keeps the stop parked until a later unambiguous cancellation. The rollback restores the WP12 guard. Both preserve ownership and grants.
