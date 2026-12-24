## AL-3702 the first three reports of Native books

| Function                                                                                                                                    | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_gifts_not_released(uuid, uuid, date, date)`                                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_posted_gifts_changed(uuid, uuid, bigint, date)`                                                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_report_figures(uuid, uuid, bigint, date, date)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_report_figure_lines(uuid, uuid, bigint, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_terms_not_decided(uuid, uuid, date, date)`                                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_report(uuid, uuid, date, date)`                                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_report_lines(uuid, uuid, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)`      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_report_gaps(uuid, uuid, date)`                                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_report(uuid, uuid, date, date)`                                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_report_lines(uuid, uuid, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)`            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_report_gaps(uuid, uuid, date)`                                                                                      | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357360000_al3702_reports.sql` adds three guarded human commands with their `public` wrappers. All three need `accounting.view` and write nothing. The migration replaces no function and changes no table.

`private.accounting_gifts_not_released` and `private.accounting_posted_gifts_changed` are definers because `tenant_guard` does not read what a posted gift names, nor whether staff corrected it. Each refuses any organization but the one entered and returns one count, never a gift.

The other three private functions hold the statements the commands run. They are invokers, so they read under the row policies and grants of `tenant_guard`.
