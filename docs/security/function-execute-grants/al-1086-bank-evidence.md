## AL-1086 bank statements and bank activity confirmed by hand

| Function                                                                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.bank_account_text_problem(text, text, text)`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_comparison_sha256(text, uuid[], private.compared_bank_row[], uuid[])`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_legal_entity(uuid, uuid)`                                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_page(uuid, uuid, uuid, uuid, boolean, date, uuid, integer)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_let_go_list(uuid[], uuid[], uuid[], integer[])`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_row_here_twice(uuid, uuid, private.compared_bank_row[], uuid[])`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_rows_come_back(uuid, private.compared_bank_row[], uuid[])`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_rows_held_again(uuid, uuid[], uuid[])`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_rows_let_go(uuid, uuid, uuid[])`                                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_rows_sha256(jsonb, integer[])`                                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_statement_overlaps(uuid, uuid, uuid, private.compared_bank_row[], date, date)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_statement_standing(uuid, uuid, text, text, uuid, uuid[])`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_statements_beside(uuid, uuid, uuid, date, date)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_bank_evidence()`                                                                                                      | DEFINER  | `postgres` (owner)                      |
| `private.compare_bank_rows(uuid, uuid, uuid, jsonb, integer[])`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.current_bank_rows(uuid, uuid)`                                                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.add_bank_account(uuid, uuid, text, text, text, uuid, uuid)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.check_bank_statement(uuid, uuid, uuid, uuid, text, jsonb, integer[], uuid)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_bank_evidence(uuid, uuid, uuid, date, text, bigint, text, uuid, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.import_bank_statement(uuid, uuid, uuid, uuid, text, bigint, jsonb, jsonb, integer[], uuid, text, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.open_bank_statement_file(uuid, uuid)`                                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.pending_bank_statement_file(uuid, uuid)`                                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_evidence(uuid, uuid, uuid, uuid, boolean, date, uuid, integer)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_bank_statement_file(uuid, text, text, bigint)`                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_bank_evidence(uuid, uuid, uuid, text, uuid, uuid)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_bank_statement(uuid, uuid, uuid, text, uuid, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.add_bank_account(uuid, uuid, text, text, text, uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.check_bank_statement(uuid, uuid, uuid, uuid, text, jsonb, integer[], uuid)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_bank_evidence(uuid, uuid, uuid, date, text, bigint, text, uuid, uuid, uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.import_bank_statement(uuid, uuid, uuid, uuid, text, bigint, jsonb, jsonb, integer[], uuid, text, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.open_bank_statement_file(uuid)`                                                                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.pending_bank_statement_file(uuid)`                                                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_bank_evidence(uuid, uuid, uuid, uuid, boolean, date, uuid, integer)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_bank_statement_file(text, text, bigint)`                                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.withdraw_bank_evidence(uuid, uuid, uuid, text, uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.withdraw_bank_statement(uuid, uuid, uuid, text, uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357357500_al1086_bank_evidence.sql` adds ten guarded human commands with their `public` wrappers. `read_bank_evidence` needs `accounting.view` and writes nothing. `check_bank_statement` needs `accounting.manage_setup` and writes nothing either: it says what an import would do. Five others need `accounting.manage_setup`, and each writes its own rows and one audit row, or nothing.

The last three are the file commands of the private file store for the kind `bank_statement`. `start_bank_statement_file` and `pending_bank_statement_file` need `accounting.manage_setup`. `open_bank_statement_file` asks only for `admin.dashboard.access` at its start, because the file store itself judges the right to read and records every opening it allows or refuses. It gives a file only to a person who holds `accounting.manage_setup` and may act for the Legal Entity of a statement imported from that file. Every answer of it leaves an audit row without a file name.

No request role reads `private.tenant_bank_accounts`, `private.bank_statements`, `private.bank_statement_withdrawals`, `private.bank_evidence_observations` or `private.bank_statement_repeats`, the service role included. The rows never change and are never removed, for every role; a successor replaces or withdraws one. A bank's own description of a payment can name a donor or a worker, so it leaves the database only through `read_bank_evidence`, `check_bank_statement` and the page that calls them, and no audit row holds it.

`private.check_bank_evidence` is a trigger function and a definer, and nobody may call it: it checks each new row against the row it follows and against the bank account it is for, for every role that writes.

`public.check_bank_statement`, `public.import_bank_statement` and `public.withdraw_bank_statement` carry `SET statement_timeout TO '60s'`, because a statement of 50,000 rows takes longer than the 8 seconds of the `authenticated` role.
