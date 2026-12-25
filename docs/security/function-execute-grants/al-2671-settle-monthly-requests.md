## AL-2671 staff settle or dismiss a follow-up about a monthly gift

| Function                                                                    | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.monthly_request_answers(text)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.monthly_task_attention_changed()`                                  | DEFINER  | `postgres` (owner)                      |
| `private.refresh_recurring_request_task(uuid, uuid, boolean)`               | INVOKER  | `postgres` (owner)                      |
| `private.refresh_task_attention(uuid, uuid)`                                | INVOKER  | `postgres` (owner)                      |
| `public.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)`       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357363600_al2671_settle_monthly_requests.sql` adds the command and its public wrapper. Staff who hold `contributions.apply_corrections` record what they found at the payment provider about an unconfirmed monthly gift request, or dismiss a monthly gift follow-up, each with a reason. The caller sends the `last_seen_at` of the item as they read it, and an answer to an item that has opened again since is refused. The command closes the Needs Attention item and its task and writes one audit row. It writes no request, gift, payment or invoice and makes nothing due to be sent.

`private.monthly_task_attention_changed()` is the trigger function on `public.recurring_groups`, `public.recurring_provider_ops`, `public.recurring_invoice_cases`, `public.mission_control_tasks` and `public.mission_control_task_links`; it runs as its owner because the roles that write those tables may not write Needs Attention items. It calls `private.refresh_task_attention`, which is replaced so that it also keeps an item for eight kinds of monthly gift task, and keeps its signature, owner, grants and search path.

`private.monthly_request_answers` names the answers that a request of one kind can take. The command checks them, and `private.refresh_recurring_request_task`, which is replaced and keeps its signature, owner, grants and search path, stores them in the details of the item, so that the Tasks page offers no other answer.
