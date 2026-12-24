## AL-3702 the first three reports of Native books

| Function                                                                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_gifts_not_released(uuid, uuid, date, date)`                                                                        | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_report(uuid, uuid, date, date)`                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_report_lines(uuid, uuid, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_report_gaps(uuid, uuid, date)`                                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_report(uuid, uuid, date, date)`                                                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_report_lines(uuid, uuid, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_report_gaps(uuid, uuid, date)`                                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357360000_al3702_reports.sql` adds three guarded human commands with their `public` wrappers. All three need `accounting.view` and write nothing. The migration replaces no function and changes no table.

`private.accounting_gifts_not_released` is a definer because `tenant_guard` does not read what a posted gift names. It refuses any organization but the one entered and returns one count, never a gift.
