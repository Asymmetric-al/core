## AL-2681 WP8b correction receipt decisions

| Function                                                                                                                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.apply_contribution_adjustment_locked(uuid, uuid, text, jsonb, text, uuid, text, text, text, uuid, uuid, text, jsonb)`       | DEFINER  | `postgres` (owner), `service_role` |
| `public.apply_contribution_adjustment_locked(uuid, uuid, text, jsonb, text, uuid, text, text, text, uuid, uuid, text, jsonb, text)` | INVOKER  | `postgres` (owner), `service_role` |
| `public.claim_correction_receipt_snapshot(uuid, uuid, uuid, text, jsonb, boolean, integer)`                                         | DEFINER  | `postgres` (owner), `service_role` |
| `public.receipt_attempt_can_project(uuid, uuid)`                                                                                    | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_open(uuid, jsonb)`                                                                                            | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                                                          | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)`                                                      | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_repair(uuid, text, text, uuid)`                                                                               | INVOKER  | `postgres` (owner), `service_role` |

Migration `20261227010000_receipt_claim_decision.sql` records the receipt decision with the adjustment. The 14-argument overload compares the decision shown to staff with the decision under lock. A mismatch rolls back a new adjustment. A replay returns the stored decision.

The snapshot claim reports a refund during the pending window. The delivery claim checks the gift and snapshot before submission. Open, settle and repair compare attempts before changing the gift’s current delivery pointer.
