## AL-1184 the optional Expense Program

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_expense_program(uuid, uuid)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_expense_program(uuid, uuid, bigint, text, date, uuid, text, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_expense_program(uuid, uuid)`                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_expense_program(uuid, uuid, bigint, text, date, uuid, text, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.expense_program_version_on(uuid, uuid, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_program_time_zone(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_program_can_start(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_reviewer_problem(uuid, uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `authz.assignment_capabilities(uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366768_al1184_expense_program.sql` adds two guarded human commands with their `public` wrappers. Both lock the tenant and the caller's membership and recheck `expenses.manage_program` before reading the available Legal Entities. `read_expense_program` writes nothing.

Saving "on" also needs `expenses.activate_program` and `expenses.assign_reviewer`. Turning off or replacing a version before its first day needs `expenses.cancel_program`. A replay checks the same rights on the live assignment, using the original save time in the previous version's pinned time zone to decide whether that version had begun. Each new save appends one version and one audit row with IDs, a number and a day.

Both act only on the Legal Entities the caller's assignment holds. One of another organization, one that does not exist, one out of reach, and a command ID first used in a Legal Entity out of reach get the same `not_found` answer, both sequentially and under a concurrent save race. The command takes one advisory lock for the entity and row locks on the caller's and the reviewer's own memberships. It locks no gift, no Field Account and no support assignment.

A new "on" locks the Legal Entity row for update before reading the program time zone and latest confirmed currency. This waits for both tax time zone edits and the foreign key check on an incoming currency version. If either value differs from what finance reviewed, the command returns `stale` without writing. A retry compares both values with the saved version. Turning off takes nulls for both arguments.

No request role reads or writes `private.expense_program_versions`, the service role included. Triggers that stay on in replica mode refuse every change and removal of a row for every role. No row means the program is off.

The four `private` functions are read-only invokers that run under the caller's own row security: which version counts on a day, the time zone those days are in, whether a program may be turned on (never in production, while an approved expense does not lower the support balance), and why a staff assignment can't review.

The migration also checks the definition hash, owner and grants of `authz.assignment_capabilities(uuid)` before replacing it whole with the five expense capabilities added to `staff_finance`; its marks, owner and grants are unchanged.
