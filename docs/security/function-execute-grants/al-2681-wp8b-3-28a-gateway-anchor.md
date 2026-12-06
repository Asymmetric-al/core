## AL-2681 WP8b stored sources for gateway mail

| Function                                                                                            | Security | EXECUTE grantees (exact)                           |
| --------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.mail_error_needs_scrub(text)`                                                              | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.only_legacy_mail_receipt_fields()`                                                         | INVOKER  | `postgres` (owner)                                 |
| `private.require_mail_source(uuid, uuid, jsonb)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `public.check_correction_receipt_claim_current(uuid, uuid, uuid, uuid)`                             | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                          | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_claim_anchored(uuid, uuid, uuid, text, jsonb, text, text, boolean)`           | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_open(uuid, jsonb)`                                                            | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_open_anchored(uuid, uuid, jsonb)`                                             | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_repair(uuid, text, text, uuid)`                                               | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_repair_anchored(uuid, uuid, text, uuid)`                                      | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)`                      | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.mail_delivery_settle_anchored(uuid, uuid, uuid, text, text, text, text, timestamptz)`       | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_link_source_id(text, text)`                                                            | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.mail_prepare_test_request(uuid, uuid, uuid, uuid)`                                          | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.mail_receipt_donation_refunded(uuid)`                                                       | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.receipt_attempt_can_project(uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `tenant_guard.mail_delivery_claim_anchored(uuid, uuid, uuid, text, jsonb, text, text, boolean)`     | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_open_anchored(uuid, uuid, jsonb)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_repair_anchored(uuid, uuid, text, uuid)`                                | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_delivery_settle_anchored(uuid, uuid, uuid, text, text, text, text, timestamptz)` | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.mail_prepare_test_request(uuid, uuid, uuid, uuid)`                                    | DEFINER  | `tenant_guard` (owner), `service_role`             |

Migration `20261229010000_mail_gateway_anchors.sql` adds five workers. Each public entry compares the caller’s expected organization while reading the stored anchor. Open checks related records before creating or reusing a delivery. Claim and settle match the delivery ID, organization and source ID before delegating the decision to the deployed state machine. Repair validates the gift and its receipt source. A trigger restricts legacy-gift updates to receipt fields.

A staff test request retains its membership, organization and creation time. The routing view lists IDs, organizations, kinds and purposes to the service role. The selector lookup returns an issued link or invitation ID. Neither interface returns a verifier.
