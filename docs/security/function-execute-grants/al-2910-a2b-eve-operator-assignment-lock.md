## AL-2910 A2b: the Eve operator opening locks the administrator row

| Function                                        | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.begin_eve_operator_command(uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270147010000_al2910_eve_operator_assignment_lock.sql` replaces the opening of every Eve human command whole. After `tenant_guard.begin_human_command` it re-reads the selected assignment `FOR SHARE` and refuses (42501) unless that row is still the caller's live staff row carrying the administrator flag, so a demotion cannot commit between the opening and the command's write. `CREATE OR REPLACE` keeps the owner and the grant: no grantee changes.
