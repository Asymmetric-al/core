## AL-2681 receipt copy confirmation

| Function                                                                                       | Security | EXECUTE grantees (exact)                           |
| ---------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `authz.receipt_target_withhold(uuid, uuid)`                                                    | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `authz.reconciled_receipt_parent_accepted(uuid, uuid)`                                         | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.check_reissued_receipt_open()`                                                        | DEFINER  | `postgres` (owner)                                 |
| `private.receipt_copy_chain(uuid, uuid, uuid, uuid, integer)`                                  | INVOKER  | `postgres` (owner)                                 |
| `private.receipt_request_work(uuid, uuid, uuid, text)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.reserve_receipt_request(tenant_guard.command_context, uuid, uuid, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.staff_receipt_delivery_state(uuid, uuid)`                                             | INVOKER  | `postgres` (owner)                                 |
| `tenant_guard.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb)`               | DEFINER  | `tenant_guard` (owner), `authenticated`            |

In `20270223010000_al2681_receipt_resend_version.sql`, the staff command distinguishes a retry from a confirmed additional copy. The private helper follows the reviewed delivery chain within one organization, staged gift, donor and receipt version. The staff reader and mail worker use that history to recognize an accepted receipt while retaining the latest attempt as the parent for a confirmed copy.
