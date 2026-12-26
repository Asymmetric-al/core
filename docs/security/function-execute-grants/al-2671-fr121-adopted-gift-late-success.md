## AL-2671 FR121 (finding FR-121) late success of an adopted gift

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.lock_undated_adopted_gift_entity(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.date_adopted_gift_from_success(uuid, uuid)`                                                     | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.money_apply_payment_event(uuid)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357366100_al2671_adopted_gift_late_success.sql` adds the first two functions and patches the payment reducer and the staff decision on parked work, whose owners, modes and grants do not change. No request role can call the first three. The staff decision still checks the caller's session, assignment and `contributions.use_provider_actions` before it reads anything.

- `private.date_adopted_gift_from_success` gives a gift that finance adopted without a payment time the event reference and payment time of its own signed success, after the reducer sealed that success. The reducer calls it when it seals the success, and the staff decision calls it after it closes a `payment_contradiction` case about that payment. It is a definer because the guard may insert `stripe_event_id` but not update it, and may not write `paid_at` at all. It takes an intake id and the member of staff for its audit row, if there is one. It reads the organization from the guard's context and finds the event itself, so a caller cannot choose the evidence. It writes only those two columns, of an unposted gift that has neither and no date, while no contradiction is open, and adds one audit row. It returns nothing.
- `private.lock_undated_adopted_gift_entity` takes the legal entity's row in share mode before the caller locks the intake, so the reducer, the staff decision and the tax time zone command lock in one order. It reads and locks as the guard, and returns whether the intake has an undated gift.
