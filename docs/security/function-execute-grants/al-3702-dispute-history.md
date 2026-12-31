## AL-3702 dispute history on upgrade and rollback

| Function                                                                                        | Security | EXECUTE grantees (exact) |
| ----------------------------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.rebuild_gift_dispute_steps(public.gift_disputes)`                                      | INVOKER  | `postgres` (owner)       |
| `private.gift_dispute_opening_shares(public.gift_disputes, uuid, public.stripe_connect_events)` | INVOKER  | `postgres` (owner)       |

Migration `20270357366767_al3702_dispute_above_balance.sql` uses the same reconstruction for the initial backfill and the rollback check. Only the migration owner can run it. Rollback refuses any difference in the ordered rows before dropping the functions and table.

The migration also patches `private.available_dispute_cents(uuid, uuid, text, text, uuid)` (INVOKER, `postgres` owner and `tenant_guard` only). When an open dispute loses, its accepted reservation is still available to it even if another dispute stopped for review. A later release can increase that share up to the amount disputed. Deferred claims still count against new refunds and corrections.

For an opening on a posted gift, the migration uses the line balances and staff refund reservations at the time Giving accepted that opening. It orders provider movements using payment observations and accepted dispute reports. A refund list may post a member and retry later. Its last update can establish that a member moved before opening. A later update leaves the order to the posted entry's creation time. If the evidence cannot establish the order or cover the amount, the migration stops with SQLSTATE `23514` and reports the dispute ID. A loss or reinstatement always uses its own posted entries.

The same migration narrows the messages used by `private.provider_dispute_days(uuid, text, boolean, text)` (INVOKER, `postgres` owner only). A prevention can date a gift's release only if it was processed after the opening and its provider timestamp is at least as recent as the opening and every intervening open observation for that dispute. Earlier preventions remain in the replay history. The private views `provider_dispute_reports` and `effective_gift_dispute_steps` run with invoker rights and have no non-owner grants.
