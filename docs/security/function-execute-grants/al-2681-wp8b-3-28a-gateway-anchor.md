## AL-2681 WP8b stored sources for gateway mail

| Function                                                                                            | Security | EXECUTE grantees (exact)                           |
| --------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.mail_error_needs_scrub(text)`                                                              | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.only_legacy_mail_receipt_fields()`                                                         | INVOKER  | `postgres` (owner)                                 |
| `private.require_mail_source(uuid, uuid, jsonb)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `public.check_correction_receipt_claim_current(uuid, uuid, uuid, uuid)`                             | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                          | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_claim_anchored(uuid, uuid, text, jsonb, text, text, boolean)`                 | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_open(uuid, jsonb)`                                                            | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_open_anchored(uuid, jsonb)`                                                   | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_repair(uuid, text, text, uuid)`                                               | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_repair_anchored(uuid, text, uuid)`                                            | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)`                      | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_settle_anchored(uuid, uuid, text, text, text, text, timestamptz)`             | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_link_source_id(text, text)`                                                            | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.mail_prepare_test_request(uuid, uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_receipt_donation_refunded(uuid)`                                                       | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.receipt_attempt_can_project(uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `tenant_guard.mail_delivery_claim_anchored(uuid, uuid, uuid, text, jsonb, text, text, boolean)`     | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_open_anchored(uuid, uuid, jsonb)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_repair_anchored(uuid, uuid, text, uuid)`                                | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_settle_anchored(uuid, uuid, uuid, text, text, text, text, timestamptz)` | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_prepare_test_request(uuid, uuid, uuid, uuid)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`             |

Migration `20261229010000_mail_gateway_anchors.sql` adds public worker entries that read the source, delivery or gift to obtain its organization. The guard checks linked records before using the existing delivery state machine. The private trigger restricts changes to receipt fields on legacy gifts. The selector lookup returns only the ID of the corresponding issued link or invitation. Each staff test request binds its retry identifier to the sender setting’s organization and staff assignment.
