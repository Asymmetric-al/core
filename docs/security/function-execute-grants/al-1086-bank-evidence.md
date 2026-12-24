## AL-1086 bank statements and bank activity confirmed by hand

| Function                                                                                                          | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.bank_account_text_problem(text, text, text)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_comparison_sha256(private.compared_bank_row[], uuid[])`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_legal_entity(uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_rows_let_go(uuid, uuid, uuid[])`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_statement_standing(uuid, uuid, text, text, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_bank_evidence()`                                                                                   | DEFINER  | `postgres` (owner)                      |
| `private.compare_bank_rows(uuid, uuid, jsonb)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.current_bank_rows(uuid, uuid)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.add_bank_account(uuid, uuid, text, text, text, uuid, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.check_bank_statement(uuid, uuid, uuid, text, jsonb, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_bank_evidence(uuid, uuid, uuid, date, text, bigint, text, uuid, uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.import_bank_statement(uuid, uuid, uuid, uuid, text, jsonb, jsonb, uuid, text, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_bank_evidence(uuid, uuid, uuid, uuid, boolean, date, uuid, integer)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_bank_evidence(uuid, uuid, uuid, text, uuid, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_bank_statement(uuid, uuid, uuid, text, uuid, uuid)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.add_bank_account(uuid, uuid, text, text, text, uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.check_bank_statement(uuid, uuid, uuid, text, jsonb, uuid)`                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_bank_evidence(uuid, uuid, uuid, date, text, bigint, text, uuid, uuid, uuid)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.import_bank_statement(uuid, uuid, uuid, uuid, text, jsonb, jsonb, uuid, text, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_bank_evidence(uuid, uuid, uuid, uuid, boolean, date, uuid, integer)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.withdraw_bank_evidence(uuid, uuid, uuid, text, uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.withdraw_bank_statement(uuid, uuid, uuid, text, uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357355000_al1086_bank_evidence.sql` adds seven guarded human commands with their `public` wrappers. `read_bank_evidence` needs `accounting.view` and writes nothing. `check_bank_statement` needs `accounting.manage_setup` and writes nothing either: it says what an import would do. The other five need `accounting.manage_setup`, and each writes its own rows and one audit row, or nothing.

No request role reads `private.tenant_bank_accounts`, `private.bank_statements`, `private.bank_statement_withdrawals`, `private.bank_evidence_observations` or `private.bank_statement_repeats`, the service role included. The rows never change and are never removed, for every role; a successor replaces or withdraws one. A bank's own description of a payment can name a donor or a worker, so it leaves the database only through `read_bank_evidence`, `check_bank_statement` and the page that calls them, and no audit row holds it.

`private.check_bank_evidence` is a trigger function and a definer, and nobody may call it: it checks each new row against the row it follows and against the bank account it is for, for every role that writes.

`public.check_bank_statement`, `public.import_bank_statement` and `public.withdraw_bank_statement` carry `SET statement_timeout TO '60s'`, because a statement of 50,000 rows takes longer than the 8 seconds of the `authenticated` role.
