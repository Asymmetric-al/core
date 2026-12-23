## AL-2671 staff are told of an unconfirmed monthly gift request

| Function                                                      | Security | EXECUTE grantees (exact) |
| ------------------------------------------------------------- | -------- | ------------------------ |
| `private.recurring_request_task_changed()`                    | DEFINER  | `postgres` (owner)       |
| `private.refresh_recurring_request_task(uuid, uuid, boolean)` | INVOKER  | `postgres` (owner)       |

Migration `20270355010000_al2671_unconfirmed_monthly_requests.sql` adds both. The first is the trigger function on `public.recurring_provider_ops`, `public.recurring_groups` and `public.recurring_invoices`; it runs as its owner because the roles that write those tables may not write Needs Attention items. It calls the second, which opens or closes the task of one request. No role is granted either function, and no existing function is replaced.
