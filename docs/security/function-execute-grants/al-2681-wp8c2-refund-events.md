## AL-2681 WP8c2 refund events and receipt corrections

| Function                                                                                          | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.import_legacy_refund_effects()`                                                          | INVOKER  | `postgres` (owner)                                 |
| `private.apply_signed_refund(uuid, uuid, jsonb, uuid, text)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.book_gift_refund(uuid, uuid, private.gift_refunds, boolean)`                             | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.finish_preposted_refunds()`                                                              | INVOKER  | `postgres` (owner)                                 |
| `private.refund_allocations(uuid, uuid, bigint, jsonb)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.mail_error_needs_scrub(text)`                                                            | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.refund_fee_balance(uuid, uuid)`                                                          | INVOKER  | `postgres` (owner)                                 |
| `private.refundable_gift_lines(uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.serialize_receipt_fact_version()`                                                        | DEFINER  | `postgres` (owner)                                 |
| `public.claim_deferred_refund(uuid)`                                                              | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.donor_portal_login_lifetime(uuid, uuid, uuid)`                                            | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                        | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.money_due_work(integer)`                                                                  | INVOKER  | `postgres` (owner), `service_role`                 |
| `public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)`               | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.reduce_deferred_refund(uuid, integer)`                                                    | INVOKER  | `postgres` (owner), `service_role`                 |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)`                  | DEFINER  | `tenant_guard` (owner), `authenticated`            |
| `tenant_guard.claim_deferred_refund(uuid, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.defer_payment_event(uuid, uuid, integer)`                                           | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.reduce_deferred_refund(uuid, uuid, integer)`                                        | DEFINER  | `tenant_guard` (owner), `service_role`             |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated`            |
| `tenant_guard.run_local_giving_reconciliation(uuid,uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated`            |

Migration `20261231030000_wp8c2_refund_events.sql` adds a fenced claim and reducer for stored refund events. The worker derives the organization from the event and records allocations and receipt corrections under the gift lock.
