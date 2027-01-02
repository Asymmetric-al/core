## AL-3702 a person settles payouts that Core can't book, and takes that back

| Function                                                                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.preview_settled_payout(uuid, uuid, jsonb)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.preview_settled_payout(uuid, uuid, jsonb)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.settle_payout(uuid, uuid, jsonb, text, text, uuid, uuid)`                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.settle_payout(uuid, uuid, jsonb, text, text, uuid, uuid)`                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_payout_rounds_hold(private.accounting_posting_intents)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.accounting_payout_turned(private.accounting_posting_intents)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_account_holds(uuid, uuid, jsonb, jsonb)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_costs_to_release(uuid, uuid, text[])`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_movements_undone(uuid, uuid, date, uuid[], text[])`                                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_by_hand(tenant_guard.command_context, uuid, jsonb, text)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_by_hand_text(private.accounting_posting_intents)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, uuid[], text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_choice_valid(jsonb)`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_for_a_person(text, text, jsonb)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_review(uuid, uuid, jsonb, jsonb, jsonb)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_undo_problem(private.accounting_posting_intents)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_undoing(private.accounting_posting_intents)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_undone(uuid, uuid)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, uuid[], uuid)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, uuid[], text, text)`        | INVOKER  | none (dropped)                          |

Migration `20270357366936_al3702_settle_payouts.sql`. Two commands are new. The first statement of each enters the organization and asks for `accounting.manage_setup`, the right for an entry by hand. `preview_settled_payout` writes nothing and asks for the right once more after it has read the books. `settle_payout` holds the live assignment until it commits, and writes one release with one entry and one audit row, or nothing. It takes only what the preview showed: its digest has to be the same. The amount is the processor's, and a person gives only the shares of the Funds, which have to add up to it.

`private.accounting_payout_review` only counts rows in `private.accounting_posting_intents` for the same tenant, settlement account, payout and event to determine the next payout round.

`private.accounting_store_release` is the end of `tenant_guard.create_accounting_release`, moved into a function that both commands call. It is the only new function that writes, with the rights the guard had already. `private.accounting_payout_candidate` gets one more argument that has a default, what a person says of one payout. It is created with it, and its older form is dropped, in one transaction. The two checks of a stored step, `private.accounting_payout_rounds_hold` and `private.accounting_payout_turned`, stay with `postgres`, for the check at commit and after a restore.

`private.accounting_movements_undone` runs as its owner, because it asks which steps of a dispute wait for an entry (`private.accounting_dispute_steps_not_booked`), and that stays with `postgres`. It answers only for the organization that is entered, writes nothing, and gives back the IDs of movements and posted gifts.

It replaces these functions with the same owner, mode and grantees: `private.accounting_opening_covers_payouts`, `private.accounting_opening_rest`, `private.accounting_payout_balance`, `private.accounting_payout_balance_holds`, `private.accounting_payout_complete`, `private.accounting_payout_content`, `private.accounting_payout_first_step`, `private.accounting_payout_from_the_opening`, `private.accounting_payout_members`, `private.accounting_payout_release_complete`, `private.accounting_payout_totals`, `private.accounting_payout_window`, `private.accounting_payouts_open`, `private.accounting_store_payout`, `private.close_payouts`, `private.native_entry_source`, `private.native_payout_intent_holds`, `tenant_guard.create_accounting_release`, `tenant_guard.read_accounting_chart` and `tenant_guard.read_accounting_release`.

Migration `20270357366938_al3702_payout_own_costs.sql` makes no function and replaces `private.accounting_payout_candidate`, `private.accounting_payout_complete`, `private.close_payouts` and `private.settlement_costs_at` in the same way.

No table's grants change. No answer names a donor or a gift. The shares name the Funds of the books, and a missionary's Fund comes back without its name (`private.accounting_funds_named`).
