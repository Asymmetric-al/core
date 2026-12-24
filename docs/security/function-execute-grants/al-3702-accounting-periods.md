## AL-3702 the accounting periods of Native books: soft close and reopening

| Function                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.native_period_state(uuid, uuid, bigint, date)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_accounting_period_change()`                                                    | DEFINER  | `postgres` (owner)                      |
| `private.native_periods(uuid, uuid, bigint, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_period_admission(uuid, uuid, date, text, tenant_guard.command_context, text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_periods(uuid, uuid)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.change_accounting_period(uuid, uuid, text, date, bigint, text, uuid, uuid)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_periods(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.change_accounting_period(uuid, uuid, text, date, bigint, text, uuid, uuid)`           | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357339600_al3702_accounting_periods.sql` adds two guarded human commands with their `public` wrappers. `read_accounting_periods` needs `accounting.view` and writes nothing. `change_accounting_period` needs `accounting.manage_setup`. Reopening a hard closed period also needs a fresh proof of identity, and opening it fully needs `accounting.open_closed_periods`. It writes one row of `private.accounting_period_changes` and one audit row, or nothing.

The migration replaces one standing function with the same owner, mode and grantees: `authz.assignment_capabilities(uuid)`. Only its list grows, by `accounting.adjust_closed_periods` and `accounting.open_closed_periods`.

No request role reads `private.accounting_period_changes`, the service role included. The trigger function is a definer and nobody may call it: it refuses, for every role that writes, a row that does not follow from the rows before it.

`private.native_period_admission` is the one question a posting to Native books asks about its date. The entries of `20270357315000` call it.
