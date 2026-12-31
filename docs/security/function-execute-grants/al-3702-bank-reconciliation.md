## AL-3702 bank reconciliation of the books an organization keeps in Core

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.account_reconciled_through_month(uuid, uuid, uuid, date)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_account_of_ledger(uuid, uuid)`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_changes(uuid, uuid)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_fund_shares(uuid, uuid, jsonb)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_content(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_figures(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_lines(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_proposals(uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_rows(uuid, uuid)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_rows_page(uuid, uuid, boolean, bigint, date, date, integer, integer)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_scope(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_reconciliation_start(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.changed_bank_reconciliations(uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_bank_ledger_link()`                                                                                  | DEFINER  | `postgres` (owner)                      |
| `private.guard_bank_reconciliation()`                                                                               | DEFINER  | `postgres` (owner)                      |
| `private.guard_bank_reconciliation_work()`                                                                          | DEFINER  | `postgres` (owner)                      |
| `private.keep_reconciled_balance()`                                                                                 | DEFINER  | `postgres` (owner)                      |
| `private.reconciled_balance_problem(uuid, date, jsonb)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.undo_misfit_bank_matches(uuid, uuid)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.change_bank_matches(uuid, uuid, uuid, jsonb, uuid[], bigint, uuid, uuid)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.link_bank_ledger(uuid, uuid, uuid, uuid, text, bigint, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_reconciliation(uuid, uuid, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_reconciliation_list(uuid, uuid, uuid, text, boolean, bigint, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_reconciliations(uuid, uuid)`                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_finished_bank_reconciliation(uuid, uuid, uuid, integer, integer, integer)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_bank_reconciliation(uuid, uuid, uuid, uuid, jsonb, bigint, uuid, uuid)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.settle_bank_reconciliation(uuid, uuid, uuid, text, text, bigint, uuid, uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.change_bank_matches(uuid, uuid, uuid, jsonb, uuid[], bigint, uuid, uuid)`                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.link_bank_ledger(uuid, uuid, uuid, uuid, text, bigint, uuid, uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_bank_reconciliation(uuid, uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_bank_reconciliation_list(uuid, uuid, uuid, text, boolean, bigint, date, date, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_bank_reconciliations(uuid, uuid)`                                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_finished_bank_reconciliation(uuid, uuid, uuid, integer, integer, integer)`                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_bank_reconciliation(uuid, uuid, uuid, uuid, jsonb, bigint, uuid, uuid)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.settle_bank_reconciliation(uuid, uuid, uuid, text, text, bigint, uuid, uuid)`                               | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366793_al3702_bank_reconciliation.sql` adds eight guarded human commands with their `public` wrappers. The four reads (`read_bank_reconciliations`, `read_bank_reconciliation`, `read_bank_reconciliation_list` and `read_finished_bank_reconciliation`) need `accounting.view` and write nothing. The four others need `accounting.manage_setup`: `link_bank_ledger` says which ledger account a bank account belongs to and why, `save_bank_reconciliation` keeps the end date, the closing balance and the open items of the opening, `change_bank_matches` puts bank rows and lines of the books together or takes them apart, and `settle_bank_reconciliation` finishes or reopens, each with a reason that the event and the audit row keep. Each writes its rows and one audit row, or nothing. None writes an entry, a line of an entry or a row of a bank statement.

The new tables `private.bank_ledger_links`, `private.bank_reconciliations`, `private.bank_reconciliation_open_items`, `private.bank_reconciliation_members` and `private.bank_reconciliation_events` are read by no request role, the service role included. The rows of `private.bank_ledger_links` and `private.bank_reconciliation_events` never change and are never removed. The matches and open items of a finished reconciliation can't be changed until it is reopened, for every role.

The bank's own words about a payment leave the database only through `read_bank_reconciliation_list` and the proposals of `read_bank_reconciliation`, to people who may read the bank evidence (`accounting.view`). No new table, audit row or error holds them. Funds that have no worker come back by name; a worker's Fund comes back without its name (`funds_missionary_kind_check`).

`private.keep_reconciled_balance()` and the three `private.guard_bank_*()` functions are trigger functions and nobody may call them. When a transaction commits, `private.keep_reconciled_balance()` refuses, for every role that writes, entry lines that change the balance of a reconciled account on or before the last finished end date. `private.reconciled_balance_problem(uuid, date, jsonb)` answers the same question before an entry is posted: the account, the date and the name of the bank account, or nothing. The refusal has the code `23R01`, and its detail holds the same three, from which the API makes one sentence. Like any trigger, it can be switched off by whoever owns the database.

`private.account_reconciled_through_month(uuid, uuid, uuid, date)` is for the close of a month: it answers whether one account is reconciled through that month, or why not. No command calls it yet.

The migration replaces two standing functions with the same owner, mode and grantees, and changes no existing grant. `private.accounting_account_is_used(uuid, uuid)` now also answers yes for an account of the books that a bank account is linked to, so its role stays `bank` for every role that writes until the link changes. `tenant_guard.read_accounting_chart(uuid, uuid)` also returns the label of that bank account when only the link holds the role; whoever may read the chart may read the bank evidence (`accounting.view`).
