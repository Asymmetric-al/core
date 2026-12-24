## AL-3702 the periods of Native books: soft close and reopening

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

`authz.assignment_capabilities(uuid)` keeps the callers it had; only its list grows.
