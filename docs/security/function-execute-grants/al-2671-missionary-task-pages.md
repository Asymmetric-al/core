## AL-2671 a missionary's own tasks, a page at a time

| Function                                                                                                    | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_task_counts(timestamptz, timestamptz, uuid)`                                             | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_task_sort_key(text, uuid, uuid, uuid)`                                                   | DEFINER  | `postgres` (owner), `authenticated` |
| `private.task_status_of(text)`                                                                              | INVOKER  | `postgres` (owner)                  |
| `private.task_type_of(text)`                                                                                | INVOKER  | `postgres` (owner)                  |
| `private.task_priority_of(text)`                                                                            | INVOKER  | `postgres` (owner)                  |
| `private.task_in_view(text, text, timestamptz, timestamptz, timestamptz)`                                   | INVOKER  | `postgres` (owner)                  |

Migration `20270339010000_al2671_missionary_task_pages.sql` adds these functions and changes nothing that exists. The three public functions take the tenant and the worker from `private.require_caller_missionary_worker()` and never from an argument, so a caller with no missionary workspace is refused and an id of another worker's task or partner is answered like an unknown one. `missionary_task_page` returns at most 100 tasks, or 25 a column for the board. It names a partner, and searches a partner's name, only when `private.donor_named_to_worker` allows it. The four private helpers read no table.
