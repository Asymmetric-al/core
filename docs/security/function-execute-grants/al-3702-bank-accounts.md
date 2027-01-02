## AL-3702 bank accounts of the books at a month end

| Function                                                                                                     | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.accounting_account_holds_money(uuid, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_close_view(uuid, uuid, bigint, date)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_lines_before(uuid, uuid, date)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_opening_items_open(uuid, uuid, date)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_content(uuid, uuid)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_figures(uuid, uuid)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_proposals(uuid, uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_bank_account_states(uuid, uuid, bigint, date, boolean)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_bank_accounts(uuid, uuid, bigint, date)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_bank_unexplained(uuid, uuid, bigint, date)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_accounting_account()`                                                                         | DEFINER  | `postgres` (owner)                      |
| `private.guard_bank_reconciliation_work()`                                                                   | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.change_accounting_account(uuid, uuid, text, uuid, bigint, text, text, text, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.hard_close_accounting_period(uuid, uuid, date, bigint, text, jsonb, text, uuid, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.link_bank_ledger(uuid, uuid, uuid, uuid, text, bigint, uuid, uuid)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_accounting_entry(uuid, uuid, jsonb)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_reconciliation(uuid, uuid, uuid)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_reconciliations(uuid, uuid)`                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_bank_reconciliation(uuid, uuid, uuid, uuid, jsonb, bigint, uuid, uuid)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270358100100_al3702_bank_accounts_at_close.sql`. Four functions are new: `accounting_account_holds_money`, `bank_lines_before`, `bank_opening_items_open` and `close_bank_unexplained`. All four are invokers that only read, so the guard sees through them what its own rights show. `close_bank_account_states` is dropped and created again with a boolean argument and more columns in its answer. Its owner, mode and grantees stay the same. The other fourteen are replaced with the same owner, mode, arguments and grantees. Each command still enters the organization and asks for the same right as before.

`private.bank_reconciliation_open_items` has one new column, `missing_from`. The guard may update it, as it may the date, the reference and the amount beside it. No other table grant changes.

`close_bank_account_states` answers which bank accounts of the books keep a month open. An account that no bank account in Asym belongs to is left out once every Fund has 0.00 in it. Otherwise it is shown with each Fund's balance, added up without signs, and `hard_close_accounting_period` takes a reason for it under the same right as before, `accounting.confirm_policy`. The close keeps which bank account the reason was about, and `close_bank_unexplained` counts it for that bank account at the end of a year, until a statement of the same bank account that reaches the end of that month is finished after that close. In every month it also names a bank account that was unlinked while Asym holds a line of it or a given-up statement with a balance. In the last month of a fiscal year `close_bank_account_states` also counts what is open of an entry that corrects one the bank confirmed.

`change_accounting_account` refuses to retire a bank account while a Fund has a balance in it, and `guard_accounting_account` refuses the same to every other writer, under the lock of the books and only in a `READ COMMITTED` transaction, whose view of the entries is never older than that lock. `link_bank_ledger` takes a retired account that has entries. `save_bank_reconciliation` takes an opening balance for the first statement of books that started from nothing, where each item says whether it was already at the bank; `bank_opening_items_open` answers which of them nothing explains yet. `preview_accounting_entry` says when a finished reconciliation protects the date, for the accounts of the entry's own entity only, and `read_bank_reconciliations` says which accounts have entries.
