## AL-3702 an open dispute with a missionary's share stands in the program Fund

| Function                                                               | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_dispute_cash(uuid, uuid, date, uuid)`              | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_gift_changes_since(uuid, uuid, date)`              | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_missionaries_with_gifts(uuid, uuid, uuid[])`       | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_open_program_funds(uuid, uuid, uuid[])`            | INVOKER  | `postgres` (owner)                 |
| `private.gift_refund_answers(private.gift_refunds)`                    | INVOKER  | `postgres` (owner)                 |
| `private.staff_refund_outcome_at(public.contribution_refund_attempts)` | INVOKER  | `postgres` (owner)                 |

Migration `20270357366759_al3702_dispute_program_fund.sql` adds no command and no table.

`private.staff_refund_outcome_at` dates a staff refund from its final answer. An immediate answer with no linked correction uses the attempt’s finalization. A refund that was pending uses the linked correction’s `applied_at` or `failed_at`. If the processor paid and the local update failed, `public.converge_contribution_refund_attempt_locked` now records the correction’s failure time just as direct finalization does. It keeps its owner, arguments, lock order and service-only grant. Adoption for review and audit completion can both change `updated_at` without changing the day the money left.

An older correction can prove that money left without saying when. If the request was already finalized at the opening, `private.accounting_dispute_cash` reserves the possible debit. A signed success dates the payment from the first evidence that money left. The refund’s creation date includes the wait. A failure alone can date the return while leaving the debit undated. In that case the reservation ends on the return day, and `private.accounting_gift_changes_since` holds openings through that day. The inverse restores the previous rules and keeps existing evidence intact.

`private.gift_refund_answers` dates a refund from messages Giving accepted for that payment, amount and currency, including individual refunds retained from a charge list and answers to staff requests. A matching staff success still dates the debit when the first message reports the return. It counts once, even when a signed message also confirms the debit. Both posted and staged gifts use these dates for the opening.

`private.accounting_dispute_cash` returns one amount for the entered organization and the requested Legal Entity. It reads the refund dates and posted changes that only the owner can date. Before posting, `private.accounting_staged_gifts_left` also deducts prior losses. It now returns the total alone for an incomplete split. Both the opening review and its findings use the same limit, even before a staged gift exists.

`private.accounting_missionaries_with_gifts` says toward which of the missionaries it is asked about one Legal Entity holds a gift of which something is left: their IDs, never a gift, an amount or a name. It is a definer because `tenant_guard` does not read what a gift line names, and it refuses any organization but the one entered. Only `tenant_guard.read_accounting_fund_mapping` calls it, for removed missionaries without a Fund and only until the books start, so that Finance can still choose a Fund for them. The answer of the command says neither that a missionary was removed nor why they are listed.

`private.accounting_open_program_funds` gives the program Fund of each missionary it is asked about while that Fund is open in Giving. Its rows name missionaries, so only `postgres` may call it. The two definers that do, `private.accounting_gifts_left` and `private.accounting_staged_gifts_left`, answer the Fund (`books_fund_id`) and not the missionary.

Those two and `private.native_package_disputes` are dropped and created again in the same transaction with the same arguments, owner, mode and grantees, because their answers gain or rename a column. `private.native_package_findings`, `tenant_guard.read_opening_package` and `tenant_guard.read_accounting_fund_mapping` are replaced with the same owner, mode and grantees.

A person who reads an opening with an open dispute sees an amount in a Fund, or an amount that has no Fund yet, and never which missionary it is for.
