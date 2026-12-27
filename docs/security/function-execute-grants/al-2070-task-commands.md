## AL-2070: missionary task commands

| Function                                                                                    | Security | EXECUTE grantees (exact)                            |
| ------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------- |
| `tenant_guard.missionary_task_command(uuid, uuid, text, uuid, integer, jsonb, jsonb, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `public.missionary_task_command(uuid, uuid, text, uuid, integer, jsonb, jsonb, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`                 |
| `tenant_guard.missionary_task_receipt(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `public.missionary_task_receipt(uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `authenticated`                 |
| `private.missionary_task_now(uuid, uuid, uuid)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `private.task_status_of(text)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `private.count_missionary_task_change()`                                                    | INVOKER  | `postgres` (owner)                                  |
| `public.missionary_task_sort_key(text, uuid, uuid, uuid)`                                   | DEFINER  | `postgres` (owner), `authenticated`, `tenant_guard` |

Migration `20270357313000_al2070_missionary_task_commands.sql` adds the two commands a missionary's own task API calls on the caller's token. Both open with `tenant_guard.begin_human_command`, hold the assignment and resolve the caller's own ministry before they answer anything. `tenant_guard` gains EXECUTE on `public.missionary_task_sort_key` and `private.task_status_of`, because the command places a task in the transaction that writes it. `count_missionary_task_change` is a trigger function: it needs no EXECUTE grant.
