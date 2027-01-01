## AL-3702 the payment processor's payouts go into books that Asym keeps

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb, jsonb)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb, jsonb)`       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.link_payout_destination(uuid, uuid, uuid, text, uuid, text, bigint, uuid, uuid)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.link_payout_destination(uuid, uuid, uuid, text, uuid, text, bigint, uuid, uuid)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_payout_review(uuid, uuid, date, uuid, text)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_payout_review(uuid, uuid, date, uuid, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_payout_destinations(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_payout_destinations(uuid, uuid)`                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb)`                    | INVOKER  | none (dropped)                          |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb)`              | DEFINER  | none (dropped)                          |
| `private.accounting_intent_release(uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_opening_covers_payouts(private.accounting_posting_intents)`                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_payout_complete(private.accounting_posting_intents)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.accounting_payout_release_complete(private.accounting_releases)`                                       | INVOKER  | `postgres` (owner)                      |
| `private.accounting_payout_source_closed()`                                                                     | INVOKER  | `postgres` (owner)                      |
| `private.guard_payout_destination_link()`                                                                       | DEFINER  | `postgres` (owner)                      |
| `private.native_payout_intent_holds(private.accounting_posting_intents)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.accounting_dispute_moves(uuid, uuid[], text[])`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_part(jsonb, jsonb, bigint)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_rest(uuid, uuid, bigint, text, uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_shares(uuid, uuid, bigint, text)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, uuid[], text, text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_content(jsonb)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_days(private.processor_payouts, text, text, date)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_detail(uuid, uuid, uuid, text, integer, date, uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_fact_id(uuid, text, text)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_first_step(uuid, uuid, text)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_ids(jsonb)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_members(uuid, uuid, uuid, text, integer, date, uuid)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_shares(uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_sources_sha256(jsonb)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payout_totals(jsonb)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payouts_open(uuid, uuid, date, uuid[], uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_shares_joined(jsonb, jsonb, integer)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_shares_total(jsonb)`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_payout(uuid, uuid, bigint, text, jsonb, uuid)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_payouts(uuid, uuid, bigint, date)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_opening_at_processor(uuid, uuid, date)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.payout_bank_account(uuid, uuid, bigint, uuid, text)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_exact_snapshot(uuid, text)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_state(uuid, text, jsonb, boolean, text, text, integer, text[])`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366860_al3702_payouts.sql`. Three commands are new. The first statement of each enters the organization and asks for its right. `read_accounting_payout_review` and `read_payout_destinations` ask for `accounting.view` and write nothing. `link_payout_destination` asks for `accounting.manage_setup`: it says which bank account a destination of the payouts is, and why, and writes one row and one audit row, or nothing. `create_accounting_release` is dropped and created again in one transaction with one more argument, `p_payouts`, that has a default. It still asks for `accounting.release` first, and a caller that leaves the argument out gets what it got before.

The guard already reads the payouts, their kept lists and the processor's movements through its own policies, so only a trigger function runs with more rights than its caller. The checks at commit and the check after a restore stay with `postgres`: `private.accounting_payout_complete`, `private.accounting_payout_release_complete`, `private.accounting_intent_release`, `private.native_payout_intent_holds` and `private.accounting_opening_covers_payouts`. So do the two trigger functions, `private.accounting_payout_source_closed` and `private.guard_payout_destination_link`. Only `private.accounting_store_payout` writes: the intent of one step of a payout, its lines, and which booked movements the payout took with it.

The new tables `private.accounting_payout_sources` and `private.payout_destination_links` have forced row security. The guard may read and add rows of the organization it entered; no other role holds a right, the service role included. For every role, a row that is there never changes and is never removed. A row of `private.accounting_payout_sources` can be added only in the transaction that books its payout. `private.guard_payout_destination_link` lets in only the next revision of a link, for a destination that a payout of that provider account went to. A foreign key holds the bank account to the same legal entity.

It replaces these functions with the same owner, mode and grantees: `private.accounting_cost_candidate`, `private.accounting_effect_lines_shown`, `private.accounting_entry_closed`, `private.accounting_gift_admission`, `private.accounting_policy_content`, `private.accounting_posting_intent_closed`, `private.accounting_posting_intent_complete`, `private.accounting_refund_candidate`, `private.accounting_release_complete`, `private.accounting_release_evidence`, `private.accounting_release_lines`, `private.accounting_report_gaps`, `private.accounting_review_accounts`, `private.accounting_review_lines`, `private.accounting_review_recorded`, `private.native_book_faults`, `private.native_book_guards`, `private.native_entry_faults`, `private.native_entry_source`, `private.post_native_entry`, `private.settlement_payout_entries`, `tenant_guard.read_accounting_release`, `tenant_guard.read_accounting_releases` and `tenant_guard.read_opening_package`.

The three triggers that let lines and coverage in only with their own intent or entry now fire once for each `INSERT`, after it, instead of once for each row before it. They stay `ENABLE ALWAYS` and refuse the same rows: a line of an entry that was posted earlier, or beyond the lines of its text. A line of an entry that doesn't exist now meets the foreign key first.

No other table's grants change. No answer names a donor, a gift or a missionary's own data. A payout carries the processor's own IDs, its days and its amounts, and the shares name the Funds of the books. A missionary's Fund comes back without its name (`private.accounting_funds_named`). The answers name a bank account only by the label that the organization gave it and its last four digits, as the bank reconciliation does.

### Fees on a payout

Migration `20270357366863_al3702_payout_own_costs.sql` counts the processor's fee separately from money sent or returned. It keeps the signatures and grants above on `private.accounting_payout_candidate`, `private.accounting_payout_complete` and `private.close_payouts`, keeps the eight-argument `private.accounting_payout_members` from 862 and replaces the fee reader with its existing rights.

| Function                                                     | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.settlement_costs_at(uuid, uuid, text[], integer[])` | INVOKER  | `postgres` (owner), `tenant_guard` |
