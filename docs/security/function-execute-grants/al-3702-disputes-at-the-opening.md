## AL-3702 disputes that the opening balances hold

| Function                                                                                                | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.gift_dispute_over_before(public.gift_disputes, integer, date, text, timestamptz)`              | INVOKER  | `postgres` (owner)                 |
| `private.gift_dispute_open_at(public.gift_disputes, date, text, timestamptz)`                           | INVOKER  | `postgres` (owner)                 |
| `private.accounting_gifts_left_stored(uuid, uuid, date, uuid[])`                                        | INVOKER  | `postgres` (owner)                 |
| `private.accounting_opening_disputes(uuid, uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                 |
| `private.accounting_opening_dispute_shares(uuid, uuid, uuid, date, bigint, jsonb)`                      | INVOKER  | `postgres` (owner)                 |
| `private.accounting_opening_dispute_funds(uuid, uuid, jsonb, jsonb, jsonb)`                             | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_opening_dispute_parts(uuid, uuid, text, jsonb, jsonb, jsonb, text, boolean, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_opening_carries_gift(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                 |
| `private.accounting_opening_covers_gift_stored(uuid, uuid, date, timestamptz)`                          | INVOKER  | `postgres` (owner)                 |
| `private.accounting_opening_covers_gift(uuid, uuid, date, timestamptz)`                                 | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_steps_not_booked(uuid, uuid, bigint)`                                       | INVOKER  | `postgres` (owner)                 |
| `private.accounting_gift_changes_not_booked(uuid, uuid, bigint)`                                        | INVOKER  | `postgres` (owner)                 |
| `private.accounting_dispute_standing(uuid, uuid)`                                                       | INVOKER  | `postgres` (owner)                 |
| `private.close_ended_disputes(uuid, uuid, bigint, date)`                                                | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20270358100000_al3702_disputes_at_the_opening.sql`. It says how a dispute ends in the books when the opening balances hold what the payment processor owed for it. The end goes through the review and the release of refunds, `public.read_accounting_refund_review` and `public.create_accounting_release`. No function in `public` or `tenant_guard` is new, and none has other arguments.

What the opening holds for a dispute is read from the approved opening, the steps of the dispute and the lines of its gift. The guard may read the first two and not the last, so the functions that do it are for `postgres` alone. The guard reaches them through definers that were there before, such as `private.accounting_refund_facts`, and through two that are definers since this migration: `private.accounting_opening_covers_gift` and `private.close_ended_disputes`. Each refuses any organization but the one the command entered. They answer IDs, dates, amounts and one word, never a donor or a missionary. The checks at commit run as `postgres` and call the functions that end in `_stored`, which don't ask which organization is entered. Nothing here writes.

The guard no longer holds EXECUTE on `private.accounting_dispute_standing`. No command asked it, and it reads the opening now.

It replaces these functions with the same owner, mode and grantees: `private.accounting_dispute_complete`, `private.accounting_dispute_content`, `private.accounting_gift_changes_since`, `private.accounting_gift_disputes`, `private.accounting_gifts_left`, `private.accounting_posted_gifts_changed`, `private.accounting_refund_candidate`, `private.accounting_refund_complete`, `private.accounting_refund_facts_stored`, `private.accounting_refund_turns`, `private.close_gift_changes`, `private.close_gifts`, `private.native_dispute_intent_holds`, `private.native_package_disputes` and `private.native_package_findings`. No table's grants change.
