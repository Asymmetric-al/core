## AL-2681 WP8b correction receipt decisions

| Function                                                                                                                            | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.apply_contribution_adjustment_locked(uuid, uuid, text, jsonb, text, uuid, text, text, text, uuid, uuid, text, jsonb)`       | DEFINER  | `postgres` (owner), `service_role`     |
| `public.apply_contribution_adjustment_locked(uuid, uuid, text, jsonb, text, uuid, text, text, text, uuid, uuid, text, jsonb, text)` | INVOKER  | `postgres` (owner), `service_role`     |
| `public.claim_correction_receipt_snapshot(uuid, uuid, uuid, text, jsonb, boolean, integer)`                                         | DEFINER  | `postgres` (owner), `service_role`     |
| `public.receipt_attempt_can_project(uuid, uuid)`                                                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_open(uuid, jsonb)`                                                                                            | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                                                          | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)`                                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_repair(uuid, text, text, uuid)`                                                                               | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_receipt_clock()`                                                                                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_receipt_donation_refunded(uuid)`                                                                                       | DEFINER  | `postgres` (owner), `service_role`     |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                                                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.mail_delivery_apply_event(jsonb)`                                                                                           | DEFINER  | `postgres` (owner), `service_role`     |
| `private.mail_delivery_apply_status(uuid, uuid, text, text, timestamptz, text)`                                                     | INVOKER  | `postgres` (owner)                     |
| `public.correction_receipt_latest_attempt(uuid, uuid)`                                                                              | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20261227010000_receipt_claim_decision.sql` records the receipt decision with the adjustment. The 14-argument overload compares the decision shown to staff with the decision under lock. A mismatch rolls back a new adjustment. A replay returns the stored decision.

The snapshot claim reports a refund during the pending window. The delivery claim checks the gift and snapshot before submission. Open, settle and repair compare attempts before changing the gift’s current delivery pointer.

The receipt clock returns the database cutoff before adjustments are read. The refund check locks only the donation reached through the stored receipt attempt. Recovery stops before counting when any hold exists, including a resolved one. The remaining time sets the limit for each lock wait within the next locking statement.
