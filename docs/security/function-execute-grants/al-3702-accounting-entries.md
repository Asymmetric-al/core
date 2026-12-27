## AL-3702 the accounting entries of Native books: posting, preview and correction

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.native_entry_role_problem(text, text)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_entry_content(private.accounting_entries, jsonb)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_entry_closed()`                                                                  | INVOKER  | `postgres` (owner)                      |
| `private.accounting_entry_complete()`                                                                | DEFINER  | `postgres` (owner)                      |
| `private.native_entry_reversed_lines(uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_account_is_used(uuid, uuid)`                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_entry_request(jsonb)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_entry_check(uuid, uuid, text, tenant_guard.command_context, jsonb)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.post_native_entry(uuid, uuid, text, tenant_guard.command_context, jsonb, text, uuid, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_entry_shown(private.accounting_entries, jsonb)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_entries(uuid, uuid, date, uuid, uuid, uuid, text)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_entry(uuid, uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_accounting_entry(uuid, uuid, jsonb)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.post_accounting_entry(uuid, uuid, jsonb, text, uuid, uuid)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_entries(uuid, uuid, date, uuid, uuid, uuid, text)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_entry(uuid, uuid, uuid)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.preview_accounting_entry(uuid, uuid, jsonb)`                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.post_accounting_entry(uuid, uuid, jsonb, text, uuid, uuid)`                                  | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357352660_al3702_accounting_entries.sql` adds four guarded human commands with their `public` wrappers. `read_accounting_entries` and `read_accounting_entry` need `accounting.view`; `preview_accounting_entry` and `post_accounting_entry` need `accounting.manage_setup`. Only the last writes: one row of `private.accounting_entries`, its rows of `private.accounting_entry_lines` and one audit row, or nothing.

The migration replaces one standing function with the same owner, mode and grantees: `private.accounting_account_is_used(uuid, uuid)`. It now answers yes for an account that an entry line names.

No request role reads the two tables, the service role included. `private.accounting_entry_complete()` is a definer and nobody may call it: when a transaction commits it checks each new entry against its stored rows, for every role that writes. It reads no more than the entry's own organization. `private.accounting_entry_closed()` refuses a line that was not written with its entry.

`private.post_native_entry` is the one way to post. A command by a person calls it as `by_hand`, and it asks `private.native_period_admission` about the date and `private.native_posting_admission` about each line.
