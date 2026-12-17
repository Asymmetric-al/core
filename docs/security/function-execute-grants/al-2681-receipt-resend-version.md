## AL-2681 receipt resend version

| Function                                                                                          | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `authz.receipt_target_log_current(uuid, uuid)`                                                    | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `authz.receipt_target_withhold(uuid, uuid)`                                                       | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.check_reissued_receipt_open()`                                                           | DEFINER  | `postgres` (owner)                                 |
| `private.due_receipt_reissues(integer)`                                                           | INVOKER  | `postgres` (owner)                                 |
| `private.due_receipt_requests(integer)`                                                           | INVOKER  | `postgres` (owner)                                 |
| `private.due_receipt_targets(integer)`                                                            | INVOKER  | `postgres` (owner)                                 |
| `private.queue_receipt_resend(tenant_guard.command_context, uuid, uuid, uuid, text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.receipt_copy_parent(uuid, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.receipt_has_mailbox(uuid, uuid)`                                                         | INVOKER  | `postgres` (owner)                                 |
| `private.receipt_request_projection(uuid, uuid)`                                                  | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.receipt_request_work(uuid, uuid, uuid, text)`                                            | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.register_receipt_target_delivery()`                                                      | DEFINER  | `postgres` (owner)                                 |
| `private.reserve_receipt_request(tenant_guard.command_context, uuid, uuid, uuid, uuid, jsonb)`    | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.staff_receipt_delivery_state(uuid, uuid)`                                                | INVOKER  | `postgres` (owner)                                 |
| `private.unresolved_prior_receipt(uuid, uuid, uuid)`                                              | INVOKER  | `postgres` (owner)                                 |
| `public.mail_delivery_receipt_request_anchored(uuid, uuid, uuid, text)`                           | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_sweep(integer, text, text)`                                                 | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.staff_receipt_delivery_states(uuid[], boolean)`                                           | DEFINER  | `postgres` (owner), `authenticated`                |
| `tenant_guard.mail_delivery_receipt_request_anchored(uuid, uuid, uuid, text)`                     | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb)`                  | DEFINER  | `tenant_guard` (owner), `authenticated`            |
| `tenant_guard.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb)`        | DEFINER  | `tenant_guard` (owner), `authenticated`            |

Migration `20270223010000_al2681_receipt_resend_version.sql` keeps the staff commands on the caller’s assignment and adds an overload of the bounded staff reader. Only a receipt manager who can see the version gets its delivery ID. The private reservation checks the donor’s mailbox or the sole login linked to the same party in the organization. It grants no access to profile addresses.

The worker enters the organization through its staged gift anchor. Only the active dispatch can open the reviewed copy or record its failure. The schedule recovers abandoned requests and checks the same version on open and claim. Existing function signatures and grants stay in place.
