## AL-3702 a person settles money at the payment processor that no gift explains

| Function                                                                                                          | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.preview_settled_money(uuid, uuid, jsonb)`                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_money_to_settle(uuid, uuid)`                                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.settle_processor_money(uuid, uuid, jsonb, text, text, uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.preview_settled_money(uuid, uuid, jsonb)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_money_to_settle(uuid, uuid)`                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.settle_processor_money(uuid, uuid, jsonb, text, text, uuid, uuid)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_dispute_totals(uuid, uuid, text, text)`                                                       | INVOKER  | `postgres` (owner)                      |
| `private.accounting_excess_came_back(uuid, uuid[], text[])`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_after(uuid, uuid, uuid)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_answers(private.accounting_posting_intents)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_booked(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_by_hand(tenant_guard.command_context, uuid, jsonb, text)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_choice_valid(jsonb)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_coming_back(uuid, date, timestamptz, uuid, integer)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_complete(private.accounting_posting_intents)`                                           | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_content(jsonb, jsonb)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_excess_id(uuid, integer)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_fact_id(text, uuid)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_facts(uuid, uuid, date, timestamptz, uuid[])`                                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_facts_stored(uuid, uuid, date, timestamptz, uuid[])`                                    | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_kept(uuid, uuid)`                                                                       | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_lines(jsonb)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_movement_id(uuid, text)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_not_before(uuid, date, uuid, uuid, integer, uuid, uuid)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_pairs(uuid, uuid, date, text[])`                                                        | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_pairs_stored(uuid, uuid, date, text[])`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_parts(uuid, uuid, date, timestamptz, uuid, uuid, text, text)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_passed_on(uuid, uuid, bigint, date, timestamptz)`                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_release_complete(private.accounting_releases)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_returns(tenant_guard.command_context, private.accounting_releases, uuid[], uuid)`       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_review(uuid, uuid, jsonb, jsonb)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_review_lines(jsonb)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_roles(text, text, bigint)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_rows(bigint, jsonb, jsonb, jsonb)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_share_of_core(private.accounting_posting_intents)`                                      | INVOKER  | `postgres` (owner)                      |
| `private.accounting_money_text_rows(jsonb)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_turned_rows(uuid, uuid, boolean)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_undoing(private.accounting_posting_intents, text)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_money_units(jsonb)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_movement_exceeded(bigint, bigint, bigint)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_movement_in_the_way(jsonb, bigint, boolean)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_movements_booked(uuid, uuid, text[], uuid[])`                                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_movements_booked_stored(uuid, uuid, text[], uuid[])`                                          | INVOKER  | `postgres` (owner)                      |
| `private.accounting_movements_to_compare(uuid, uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_open_disputes(uuid, uuid)`                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_dispute_parts_found(uuid, uuid, jsonb, jsonb, jsonb, text, jsonb)`                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_payment_funds(uuid, uuid, uuid, bigint, uuid, bigint, timestamptz)`                   | INVOKER  | `postgres` (owner)                      |
| `private.accounting_payments_by_source(uuid, uuid[])`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_parts_found(uuid, uuid, jsonb, text, jsonb, jsonb)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_release_exceeds(private.accounting_releases)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_store_money(uuid, uuid, bigint, text, jsonb, uuid)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_money_release(tenant_guard.command_context, private.accounting_releases, uuid[], uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_money_intent_holds(private.accounting_posting_intents)`                                           | INVOKER  | `postgres` (owner)                      |

Migration `20270357367008_al3702_settle_processor_money.sql`. One read and one command with its preview are new. The first statement of each enters the organization and asks for a right: `accounting.view` to read the list, `accounting.manage_setup` for the preview and the command, as for an entry by hand. `preview_settled_money` writes nothing and asks for the right once more after it has read the books. `settle_processor_money` holds the live assignment until it commits, and writes one release with one entry and one audit row, or nothing. The amount comes from what the payment processor and Giving recorded. No argument takes one.

Five private functions are definers, because the guard may not read the lines of a posted gift or the entries: `private.accounting_money_facts`, `private.accounting_money_pairs`, `private.accounting_money_passed_on`, `private.accounting_movements_booked` and `private.accounting_open_disputes`. Each refuses any organization but the one that the command entered, writes nothing and answers no donor. The three functions whose names end in `_stored`, `private.accounting_money_kept`, and those that check an entry at commit or after a restore, are for `postgres` alone.

`private.accounting_store_money`, `private.accounting_store_money_release` and `private.accounting_money_returns` write: the entry's texts and lines, its release and its evidence, with the rights the guard had already. The last one runs inside `tenant_guard.create_accounting_release`, when a release books that the payment processor gave back what a person had settled.

It replaces these functions with the same owner, mode and grantees: `private.accounting_cost_candidate`, `private.accounting_costs_open`, `private.accounting_dispute_moves`, `private.accounting_dispute_standing`, `private.accounting_dispute_steps_not_booked`, `private.accounting_gift_changes_not_booked`, `private.accounting_gifts_not_released`, `private.accounting_mapping_waiting`, `private.accounting_movements_undone`, `private.accounting_opening_dispute_parts`, `private.accounting_payout_members`, `private.accounting_payout_window`, `private.accounting_posting_intent_complete`, `private.accounting_processor_money`, `private.accounting_refund_candidate`, `private.accounting_refund_facts_stored`, `private.accounting_refund_parts`, `private.accounting_release_candidate`, `private.accounting_release_complete`, `private.accounting_release_evidence`, `private.close_gifts`, `private.close_payouts`, `private.native_book_faults`, `private.native_book_guards`, `private.native_entry_faults`, `private.native_entry_source`, `private.native_line_restrictions`, `tenant_guard.create_accounting_release`, `tenant_guard.read_accounting_release` and `tenant_guard.read_accounting_release_review`.

No table's grants change. No answer names a donor, and a missionary's Fund comes back without its name (`private.accounting_funds_named`).
