## AL-3702 the chart of accounts, board designations and policy choices of Native books

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_account_roles()`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_account_text_problem(text, text)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_chart_problem(jsonb)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_account_is_used(uuid, uuid)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_accounting_account()`                                                                                | DEFINER  | `postgres` (owner)                      |
| `private.check_accounting_chart()`                                                                                  | DEFINER  | `postgres` (owner)                      |
| `private.accounting_designations_on(uuid, uuid, bigint, date)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_native_policy_choices()`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_native_choices_problem(jsonb)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_policy_asked(uuid, uuid)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_policy_undecided(jsonb)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_policy_problem(uuid, uuid, jsonb)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_posting_admission(uuid, uuid, text, uuid, boolean, text[])`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_opening(uuid, jsonb)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_waiting_for(uuid, uuid, bigint, uuid)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_content(text, integer, jsonb)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.approve_native_books(uuid, uuid, bigint, text, boolean, text, uuid, uuid)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_policy(uuid, uuid, text, integer, jsonb)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_accounting_policy(uuid, uuid, text, integer, jsonb, bigint, text, boolean, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_chart(uuid, uuid)`                                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.change_accounting_account(uuid, uuid, text, uuid, bigint, text, text, text, text, uuid, uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_board_designation(uuid, uuid, uuid, bigint, text, bigint, text, date, text, uuid, uuid)`       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_chart(uuid, uuid)`                                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.change_accounting_account(uuid, uuid, text, uuid, bigint, text, text, text, text, uuid, uuid)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_board_designation(uuid, uuid, uuid, bigint, text, bigint, text, date, text, uuid, uuid)`             | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357298000_al3702_chart_of_accounts.sql` adds three guarded human commands with their `public` wrappers. `read_accounting_chart` needs `accounting.view` and writes nothing. `change_accounting_account` and `record_board_designation` need `accounting.manage_setup`. Each writes its own row and one audit row, or nothing; a change of an account also appends its request to `private.accounting_account_commands`, so that a command id counts once.

The migration replaces six standing functions with the same owner, mode and grantees: `private.native_books_opening`, `private.native_books_waiting_for`, `private.accounting_policy_content`, `tenant_guard.approve_native_books`, `tenant_guard.read_accounting_policy` and `tenant_guard.confirm_accounting_policy`.

No request role reads `private.accounting_accounts`, `private.accounting_account_commands` or `private.accounting_board_designations`, the service role included. Two trigger functions are definers and nobody may call them: they keep the identity and class of an account and a live account for every use, for every role that writes. `private.accounting_account_is_used` answers no, because Core has no journal entries yet. The slice that adds them replaces it.

`private.native_posting_admission` is the one question a posting to Native books will ask. Nothing calls it yet.
