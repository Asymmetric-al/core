## AL-1047 one QuickBooks Online company as the books of a Legal Entity

| Function                                                                                                                                | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_attempt_problem(private.accounting_connection_attempts, uuid, uuid, text)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.outside_books_can_connect(uuid, uuid)`                                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.outside_books_refusal(uuid, uuid)`                                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_connection(uuid, uuid)`                                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.consume_accounting_connection(uuid, text, text, text, uuid)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stage_accounting_connection(uuid, uuid, text, text, text, text, text, text, timestamptz, timestamptz, timestamptz, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.reject_accounting_connection(uuid, uuid, text, uuid)`                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_accounting_connection(uuid, uuid, uuid, text, text, uuid, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_connection(uuid, uuid)`                                                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid)`                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.consume_accounting_connection(uuid, text, text, text, uuid)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stage_accounting_connection(uuid, uuid, text, text, text, text, text, text, timestamptz, timestamptz, timestamptz, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.reject_accounting_connection(uuid, uuid, text, uuid)`                                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_accounting_connection(uuid, uuid, uuid, text, text, uuid, uuid)`                                                        | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357339000_al1047_quickbooks_connection.sql` adds six guarded human commands with their `public` wrappers. `read_accounting_connection` needs `accounting.view` and writes nothing. The other five need `accounting.manage_setup`, and `begin_accounting_connection` also a fresh sign-in proof. `confirm_accounting_connection` writes the destination line, the grant, its first encrypted credentials and the connection together, or none of them. Audit rows hold ids, a key id and a reason, never a company name, a code, a state or a credential.

`private.outside_books_can_connect` answers no. While it does, beginning, using up, keeping and confirming a sign-in are all refused before anything is written.

`private.outside_books_refusal` answers why an outside company can't become the books now: the Legal Entity has books, or a preparation of its books in Asym is open. The four commands that begin, use up, keep and confirm a sign-in hold the lock `accounting_books:<tenant>` while they ask it.
