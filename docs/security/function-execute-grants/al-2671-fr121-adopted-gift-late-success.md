## AL-2671 FR121 (finding FR-121) late success of an adopted gift

| Function                                               | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------ | -------- | ---------------------------------- |
| `private.lock_undated_adopted_gift_entity(uuid, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.date_adopted_gift_from_success(uuid)`         | DEFINER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.money_apply_payment_event(uuid)`         | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366100_al2671_adopted_gift_late_success.sql` adds the first two functions and patches the payment reducer, whose owner, mode and grants do not change. No request role can call any of the three.

- `private.date_adopted_gift_from_success` gives a gift that finance adopted without a payment time the event reference and payment time of its own signed success, after the reducer sealed that success. It is a definer because the guard may insert `stripe_event_id` but not update it, and may not write `paid_at` at all. It takes only an event id, reads the organization from the guard's context, writes only those two columns of a gift under review that has neither and no date, and adds one audit row. It returns nothing.
- `private.lock_undated_adopted_gift_entity` takes the legal entity's row in share mode before the reducer locks the intake, so the reducer and the tax time zone command lock in one order. It reads and locks as the guard and returns nothing.
