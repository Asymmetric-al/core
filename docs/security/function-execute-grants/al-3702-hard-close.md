## AL-3702 the hard close of a month of the books that Asym keeps

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.hard_close_accounting_period(uuid, uuid, date, bigint, text, jsonb, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.hard_close_accounting_period(uuid, uuid, date, bigint, text, jsonb, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_close(uuid, uuid, date)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_close(uuid, uuid, date)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_close_complete()`                                                                | DEFINER  | `postgres` (owner)                      |
| `private.accounting_close_recorded()`                                                                | DEFINER  | `postgres` (owner)                      |
| `private.accounting_close_card_statement(jsonb, uuid[])`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_chain(uuid, uuid, bigint, date, bigint)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_content(uuid, uuid, bigint, jsonb, uuid[])`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_findings(uuid, uuid, bigint, date)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_money(numeric)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_reasons()`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_second_person(uuid, uuid, bigint, date, bigint, uuid)`                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_view(uuid, uuid, bigint, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_closes_unproven(uuid, uuid, bigint)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_dispute_steps_not_booked(uuid, uuid, bigint)`                                    | INVOKER  | `postgres` (owner)                      |
| `private.accounting_gifts_in_intake(uuid, uuid, date)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.close_bank_accounts(uuid, uuid, bigint, date)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_books_check(uuid, uuid, bigint, date)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_designations(uuid, uuid, bigint, date)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_due_releases(uuid, uuid, bigint, date)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_earlier_periods(uuid, uuid, bigint, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_ended_disputes(uuid, uuid, bigint, date)`                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.close_errors(uuid, uuid, bigint, date)`                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_expenses(uuid, uuid, bigint, date)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_gift_changes(uuid, uuid, bigint, date)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.close_gifts(uuid, uuid, bigint, date)`                                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.close_outside_record(uuid, uuid, bigint, date)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_period(uuid, uuid, bigint, date)`                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_provider_messages(uuid, uuid, bigint, date)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_release_evidence(uuid, uuid, bigint, date)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_released_too_much(uuid, uuid, bigint, date)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_releases_due(uuid, uuid, bigint, date)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_restrictions_short(uuid, uuid, bigint, date)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_shared_costs(uuid, uuid, bigint, date)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_subledgers(uuid, uuid, bigint, date)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366908_al3702_hard_close.sql`. Two commands are new. The first statement of each enters the organization and asks for its right. `read_accounting_close` asks for `accounting.view` and writes nothing: it returns what keeps the month open, the balances of the liability accounts, the statements that a person confirms, and one digest over all of it. `hard_close_accounting_period` asks for `accounting.manage_setup`, as the soft close does. Under the lock of the books it builds the same text again and refuses when its digest is another one, when a reason is open or can't be checked yet, or when the organization asks for a second person and the caller prepared the close. Otherwise it writes one period change, one row in `private.accounting_closes` and one audit row, or nothing.

Each reason has a function with the same arguments and result. Migration `20270357366891` added `private.close_payouts`. Four functions read gift entries and facts that the guard cannot read directly. Each requires the organization the command entered. The functions `private.close_gifts`, `private.close_gift_changes` and `private.close_ended_disputes` return references, days, amounts and kinds. They never return a donor. The function `private.accounting_gifts_in_intake` returns a number. Only the owner calls `private.accounting_dispute_steps_not_booked` and the trigger functions `private.accounting_close_complete` and `private.accounting_close_recorded`.

The new table `private.accounting_closes` has forced row security. The guard may read and add rows of the organization it entered; no other role holds a right, the service role included. For every role, a row that is there never changes and is never removed. Two deferred triggers, `ENABLE ALWAYS`, hold the record and the period change together: no hard close commits without its record, and no record without its hard close.

It replaces these functions with the same owner, mode and grantees: `private.accounting_report`, `private.native_book_faults`, `private.native_book_guards` and `tenant_guard.read_accounting_report_lines`. No other table's grants change. No answer names a donor, a gift's owner or a missionary. The record keeps the names of the accounts and Funds as they are called on that day; a Fund that serves one missionary is kept without its name.
