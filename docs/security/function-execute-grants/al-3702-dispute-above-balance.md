## AL-3702 a dispute above what is left of its gift, and the steps of every dispute

| Function                                                                          | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.gift_dispute_step_complete()`                                            | DEFINER  | `postgres` (owner)                 |
| `private.record_gift_dispute_step(public.gift_disputes, uuid, text, timestamptz)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.gift_dispute_entry_shares(uuid, uuid, text, text)`                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.gift_dispute_first_day(public.gift_disputes)`                            | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.dispute_excess_note(public.gift_disputes)`                               | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.with_dispute_excess(text, uuid, uuid)`                                   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.lost_excess_note(uuid, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.minor_units_text(bigint, text)`                                          | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366772_al3702_dispute_above_balance.sql` lets the guard's reducers record a dispute above what is left of its gift, keep each step of a dispute, and say the excess in the follow-up task. Every function here is new.

`private.gift_dispute_step_complete` is a trigger function that checks a step when its transaction commits. A deferred trigger then runs as the role that commits, which may read none of the tables it compares, so it runs as its owner. It writes nothing and answers nothing but a refusal. `private.minor_units_text` writes an amount with the decimals of its currency. It runs as its owner because `public.currency_metadata` shows the guard no rows, and it reads no table of an organization. `private.gift_dispute_first_day` tells the guard's reducer on which day the provider first opened a dispute. It runs as its owner because row security keeps a comparison inside a message out of an index, so the guard would read every message of the account. It refuses an organization other than the one entered, and answers one time. Of the new functions only `private.record_gift_dispute_step` writes: one row of `private.gift_dispute_steps`.

It replaces these functions with the same owner, mode and grantees: `tenant_guard.reduce_deferred_dispute`, `tenant_guard.reduce_deferred_refund`, `tenant_guard.resolve_parked_provider_work`, `private.reviewed_open_dispute_events`, `private.dispute_cash_margin`, `private.finalize_preposted_gift_effects`, `private.post_preposted_dispute_loss`, `private.settle_returned_staged_gift`, `private.parked_case_snapshot_evidence`, `private.current_receipt_source`, `private.accounting_staged_gifts_left`, `private.accounting_gift_disputes`, `private.accounting_gift_changes_since`, `private.decide_provider_message`, `private.stopped_provider_message`, `private.refresh_deferred_payment_attention`, `private.posted_change_effect`, `public.donor_portal_gift_page`, `public.posted_gift_effective_lines_for_tenant` with three arguments, and `public.staff_crm_person_record`.

`tenant_guard.reduce_deferred_dispute` and `private.decide_provider_message` add the key of a dispute to the new table `private.gift_dispute_date_checks` when a report can change one of its days without making a step. `tenant_guard` holds only `INSERT` on that table, through a `tenant_guard_isolation` policy that admits the entered organization, and can't read, change or remove a row. No other role but the owner has a privilege on it. `private.accounting_gift_disputes` reads it as its owner.

`authenticated` may read the new column `gift_cents` of `public.gift_disputes` where it reads `amount_cents`, behind the same policy. `public.staff_crm_person_record` gives it with each dispute. The donor's gift page and every receipt count `gift_cents` alone and say nothing of an amount above the gift.
