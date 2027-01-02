## AL-2687 and AL-2683 (WP14, WP10): login names of erased workers

| Function                                      | Security | EXECUTE grantees (exact) |
| --------------------------------------------- | -------- | ------------------------ |
| `private.withhold_logins(uuid,uuid[],uuid[])` | INVOKER  | `postgres` (owner)       |

`20270357366956_al2687_erased_staff_names.sql` adds this function. `private.erase_person` calls it just before it removes the account links. When the erased person, or a record merged into theirs, was restricted or high risk, it keeps the organization and each of that person's logins in `private.withheld_logins`, with no name and no Party. No request, service or guard role can run it.

`tenant_guard` may read `private.withheld_logins`, and row security limits it to the organization of the command. No role but the owner can write to it.

The migration also changes the text of `private.erase_person(uuid,uuid,uuid,uuid,uuid,text)`, `private.withheld_member_names(uuid)` and `private.accounting_staff_name(uuid,uuid)`. Their signatures, owners, security modes and grants stay as they were. It opens neither door of the erase command.
