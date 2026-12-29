## AL-3339 inbound staff recovery

| Function                                                                                    | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.inbound_processing_dispatch(uuid, uuid, uuid)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.admin_inbound_processing_issues(uuid, uuid)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.admin_inbound_processing_issues(uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.support_retry_inbound_body(uuid, uuid, uuid)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.support_retry_inbound_body(uuid, uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.inbound_email_dispatch_state(uuid, uuid, uuid)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.support_request_inbound_retry(uuid, uuid, text)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.support_save_inbound_route_and_resume(uuid, uuid, text, text, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366627_al3339_inbound_staff_recovery.sql` shares the worker’s dispatch selection with the dashboard reader and staff retries. The reader checks the selected tenant and dashboard capability and returns pages of message IDs, failed dispatch IDs and retry kinds. Both retry commands lock the live assignment and message before checking the expected dispatch. A routing failure remains in the history after a route save, but only the current dispatch can release the link. Dead letters remain stopped.

A new route dispatch resets a failed body fetch to pending and clears its error without changing the attempt count. Reusing a saved route leaves its result intact. The earlier retry command keeps its grants, claims, audit path and attachment keys. It declines another body retry while a saved route or body retry is fetching the message. A retry after exhaustion gets a new dispatch ID even if the previous attempt failed before reaching the provider.

Apply after `20270357366626`. Drain callers of the new functions before applying `rollback_20270357366627_al3339_inbound_staff_recovery.sql`. It restores the previous worker, retry and route-save commands and removes the new functions. No message, audit record, claim or dispatch is deleted.
