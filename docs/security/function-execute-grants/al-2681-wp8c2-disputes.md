## AL-2681 WP8c2 Disputes

| Function                                                                                             | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.append_posted_gift_successor(public.gift_receipt_facts, uuid, text, bigint, bigint, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.append_posted_gift_successor(uuid, integer, uuid, text, jsonb, text, boolean)`              | INVOKER  | `postgres` (owner)                     |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                           | INVOKER  | `postgres` (owner), `service_role`     |
| `private.apply_signed_refund(uuid, uuid, jsonb, uuid, text)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.auto_post_refund_or_deferred(uuid, uuid, uuid)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.available_dispute_cents(uuid, uuid, text, text, uuid)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.block_disputed_posting()`                                                                   | INVOKER  | `postgres` (owner)                     |
| `private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)`                     | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.book_gift_refund(uuid, uuid, private.gift_refunds, boolean)`                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.check_dispute_refund_claim()`                                                               | DEFINER  | `postgres` (owner)                     |
| `private.post_preposted_dispute_loss()`                                                              | INVOKER  | `postgres` (owner)                     |
| `private.serialize_receipt_fact_version()`                                                           | DEFINER  | `postgres` (owner)                     |
| `public.claim_deferred_dispute(uuid)`                                                                | INVOKER  | `postgres` (owner), `service_role`     |
| `public.money_due_work(integer)`                                                                     | INVOKER  | `postgres` (owner), `service_role`     |
| `public.reduce_deferred_dispute(uuid, integer)`                                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.claim_deferred_dispute(uuid, uuid)`                                                    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.defer_payment_event(uuid, uuid, integer)`                                              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reduce_deferred_dispute(uuid, uuid, integer)`                                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.posted_gift_effective_lines_for_tenant(uuid, uuid, boolean)`                                 | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270102010000_wp8c2_disputes.sql` admits signed dispute events under a worker claim. Gift posting and refund claims share the intake lock with dispute reservations. Refunds and disputes share the ledger and receipt writer.
