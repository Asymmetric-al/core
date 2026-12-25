## AL-2898 the two report reads, split into who asks and what is read

| Function                                                                    | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_legal_entity_of(uuid, uuid, uuid)`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_report(tenant_guard.command_context, uuid, date, date)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_report_gaps(tenant_guard.command_context, uuid, date)`  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_legal_entity(uuid, uuid)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_report(uuid, uuid, date, date)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_report_gaps(uuid, uuid, date)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364648_al2898_report_split.sql` adds the first three functions and replaces the last three with their signatures, owners and grants unchanged. The two entries prove the caller and `accounting.view` as before, then pass their context to the inner function, which holds the text they had. `private.accounting_legal_entity` finds the assignment of the signed-in person as before and passes it to `private.accounting_legal_entity_of`, which holds the rest of its text.

The inner functions prove no right and do not ask who is signed in. Only `tenant_guard` may execute them, so only an entry that has already proved its caller reaches them. The migration changes no table and writes nothing.
