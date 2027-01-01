## AL-3702 (agents): clearer answers of the two report reads

| Function                                                                    | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_report(tenant_guard.command_context, uuid, date, date)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_report_gaps(tenant_guard.command_context, uuid, date)`  | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366960_al3702_clearer_doorway.sql` replaces these two functions and changes no owner, mode or grant. Both answers name the currency of the books. What a report may be missing also names the months whose shared costs aren't divided, 24 at most, and the day the books start when it is asked for a month before them. Both stay reads, and no new field is a name.
