## AL-3702 late refunds: money that comes back after a dispute took more than its gift had

| Function                                                        | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.take_lost_excess(uuid, uuid, text, uuid, bigint)`      | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.late_excess_note(uuid, uuid, uuid)`                    | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.gift_dispute_late_shares(uuid, uuid, text, integer)`   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.book_lost_dispute_entries(public.gift_disputes, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.excess_still_note(uuid, uuid)`                         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.gift_dispute_late_day(private.gift_dispute_steps)`     | INVOKER  | `postgres` (owner)                 |
| `private.gift_change_source(text, text)`                        | INVOKER  | `postgres` (owner)                 |
| `private.take_lost_excess_after_request()`                      | DEFINER  | `postgres` (owner)                 |

Migration `20270357366807_al3702_late_refund_excess.sql` lets a lost dispute take money that comes back to its gift, up to what the bank took above the gift. Every function in the table is new.

`private.take_lost_excess` and `private.book_lost_dispute_entries` write. The first raises `gift_cents` of the lost dispute, books the entries of a posted gift through `private.book_gift_effect`, adds one step `lost_more`, closes an unposted gift with nothing left, and corrects the text of the follow-up tasks. It refuses an organization other than the one entered. The second runs when a gift is posted after its dispute was lost: it books the loss and each later take as entries of their own through `private.book_gift_effect_entries`. `tenant_guard` runs `private.take_lost_excess` when another dispute of the gift is won or called off, and when it records a refund that failed, that is under way, or that the gift showed without its ID. `private.take_lost_excess_after_request` is a trigger function: a refund request that ended without a refund frees money outside any provider message. It runs as its owner because the roles that end a request may not write to a dispute. It enters the organization of the row for the call and restores the setting it found.

It replaces these functions with the same owner, mode and grantees: `tenant_guard.reduce_deferred_dispute`, `tenant_guard.reduce_deferred_refund`, `private.apply_refund_evidence`, `private.book_gift_effect_entries`, `private.gift_dispute_entry_shares`, `private.gift_dispute_step_complete`, `private.gift_change_happened_at`, `private.posted_gift_change_history`, `private.current_receipt_source`, `private.serialize_receipt_fact_version`, `private.settlement_payout_composition`, `private.online_gift_payment`, `private.rebuild_gift_dispute_steps`, `private.refresh_deferred_payment_attention`, `private.deferred_payment_attention_changed`, `private.finalize_preposted_gift_effects`, `private.accounting_staged_gifts_left`, `private.field_account_line_changes`, `private.settle_field_account_gift` and `private.unposted_refund_cash`.

`private.effective_gift_dispute_steps` gives a `lost_more` step the day on which the money came back. No role but the owner can read that view.

`private.gift_change_source` names the change that an entry of a gift belongs to. Field Accounts (AL-1144) use it in the two functions above and in the view `private.field_account_provider_date_conflicts`, so money that a lost dispute took later is counted on the day it came back and not on the day of the first loss. The view still has no reader but the owner.
