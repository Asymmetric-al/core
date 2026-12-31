## AL-2671 the state of a receipt comes from its facts

| Function                                           | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------- | -------- | ----------------------------------- |
| `private.staff_receipt_delivery_state(uuid, uuid)` | INVOKER  | `postgres` (owner)                  |
| `public.staff_receipt_delivery_states(uuid[])`     | DEFINER  | `postgres` (owner), `authenticated` |
| `private.contribution_receipt_status(uuid, uuid)`  | INVOKER  | `postgres` (owner)                  |

Migration `20270357366754_al2671_receipt_state_from_facts.sql` replaces the three functions in place. Their signatures, owners, marks and grants do not change.

- `staff_receipt_delivery_state` reads the posted gift, its receipt facts and the delivery rows, and no longer the staged gift's stored receipt status. Where a proof is missing it returns no state and names what is missing.
- `staff_receipt_delivery_states` returns that name to every caller it already admits. It identifies no receipt. `public.staff_receipt_delivery_states(uuid[], boolean)` reads this function and is not replaced.
- `contribution_receipt_status` answers `unavailable` for such a gift, so the list filter can select it.

The rollback file restores the three earlier bodies with the same grants.
