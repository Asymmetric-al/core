## AL-3702 (agents): clearer answers of the two report reads

| Function                                                                                                                                    | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_report(tenant_guard.command_context, uuid, date, date)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_report_figure_lines(uuid, uuid, bigint, date, uuid, bigint, date, date, text[], uuid, uuid, text, text, uuid, integer)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_report_figures(uuid, uuid, bigint, date, date)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_report_gaps(tenant_guard.command_context, uuid, date)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_shared_cost_left(uuid, uuid, bigint, date)`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366910_al3702_clearer_doorway.sql` replaces these five functions and changes no owner, mode or grant. Both report reads name the currency of the books. What a report may be missing also names the months whose shared costs aren't divided, 24 at most, and the day the books start when it is asked for a month before them. The other three read the same rows as before, but no longer every later entry too. All stay reads, and no new field is a name.
