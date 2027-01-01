## AL-3702 the payment processor's costs go into books that Asym keeps

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_accounting_cost_review(uuid, uuid, date, uuid, text)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_cost_review(uuid, uuid, date, uuid, text)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb, jsonb)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb)`                               | INVOKER  | none (dropped)                          |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb)`                         | DEFINER  | none (dropped)                          |
| `private.accounting_cost_complete(private.accounting_posting_intents)`                                              | INVOKER  | `postgres` (owner)                      |
| `private.accounting_cost_release_complete(private.accounting_releases)`                                             | INVOKER  | `postgres` (owner)                      |
| `private.native_cost_intent_holds(private.accounting_posting_intents)`                                              | INVOKER  | `postgres` (owner)                      |
| `private.accounting_cost_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, uuid[], text, text)`       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_content(jsonb)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_fact_id(uuid, text, integer)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_first(uuid, uuid, text, integer)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_fund_usable(uuid, uuid, jsonb)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_funds(uuid, uuid)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_ids(jsonb)`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_rule_carried(uuid, uuid, jsonb)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_rule_ok(jsonb)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_cost_totals(jsonb)`                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_costs_open(uuid, uuid, date, uuid[], uuid)`                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_effect_lines_shown(uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner)                      |
| `private.accounting_month_decision(uuid, uuid, tenant_guard.command_context, bigint, date, date, text, text, text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_review_accounts(uuid, uuid, jsonb)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_review_lines(jsonb)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_review_recorded(uuid, jsonb, jsonb)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_payments_decided_later(uuid, uuid, date, text, text[])`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_cost(uuid, uuid, bigint, text, jsonb, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_costs_at(uuid, uuid, text[], integer[])`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366843_al3702_processor_fees.sql`. `read_accounting_cost_review` is new. Its first statement enters the organization and asks for `accounting.view`; it writes nothing. `create_accounting_release` is dropped and created again in one transaction with one more argument, `p_costs`, that has a default. It still asks for `accounting.release` first, and a caller that leaves the argument out gets what it got before.

The cost reader checks the current payout claims through `private.settlement_debit_ids`. Replaced and cleared claims no longer withhold a cost. The guard already reads `private.settlement_components` through its own policy, so no new function runs with more rights than its caller. `private.accounting_payments_decided_later` names the payments that were still on their way when the books opened; it reads gifts and donations through the guard's own policies. The two checks at commit, the check after a restore and `private.accounting_effect_lines_shown`, which they use, stay with `postgres`. Only `private.accounting_store_cost` writes: the intent of one cost with its two lines.

It replaces these functions with the same owner, mode and grantees: `private.settlement_processor_costs`, `private.accounting_books_occurrences`, `private.accounting_native_choices_problem`, `private.accounting_policy_books_problem`, `private.accounting_policy_content`, `private.accounting_gift_admission`, `private.accounting_refund_candidate`, `private.accounting_posting_intent_complete`, `private.accounting_release_complete`, `private.accounting_release_evidence`, `private.accounting_report_gaps`, `private.native_entry_source`, `private.native_entry_faults`, `private.native_book_faults`, `private.native_book_guards`, `tenant_guard.read_accounting_policy`, `tenant_guard.read_accounting_releases` and `tenant_guard.read_accounting_release`.

The month an entry goes into and the accounts, lines and problems of a review are worked out by `private.accounting_month_decision` and the three `private.accounting_review_` functions. They read only what the guard reads already.

No table's grants change. No answer names a donor, a gift line or a missionary: a cost carries the processor's own IDs, its day and its amount, and its Fund can't be a missionary's. The rules now come with the Funds that can bear such costs, by `private.accounting_cost_funds`, and a missionary's Fund is never among them.
