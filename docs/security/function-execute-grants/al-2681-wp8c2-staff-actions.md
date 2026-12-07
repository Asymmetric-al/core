## AL-2681 WP8c2 staff actions

| Function                                                                                          | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `apply_posted_gift_item(uuid,uuid,text,jsonb,integer,text,boolean)`                               | INVOKER  | `authenticated`, `postgres` (owner)                |
| `correct_posted_gift(uuid,integer,uuid,text,jsonb,text,boolean)`                                  | INVOKER  | `authenticated`, `postgres` (owner)                |
| `line_based_gift_lines(uuid,uuid[])`                                                              | DEFINER  | `postgres` (owner), `service_role`                 |
| `money_due_work(integer)`                                                                         | INVOKER  | `postgres` (owner), `service_role`                 |
| `private.append_posted_gift_successor(uuid,integer,uuid,text,jsonb,text,boolean)`                 | INVOKER  | `postgres` (owner)                                 |
| `private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.auto_post_refund_or_deferred(uuid,uuid,uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.available_dispute_cents(uuid,uuid,text,text,uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.check_dispute_refund_claim()`                                                            | DEFINER  | `postgres` (owner)                                 |
| `private.donation_saga_outbox_provider_rules()`                                                   | INVOKER  | `postgres` (owner)                                 |
| `private.finish_preposted_refunds()`                                                              | INVOKER  | `postgres` (owner)                                 |
| `private.historic_designated_balances(uuid,uuid)`                                                 | INVOKER  | `postgres` (owner)                                 |
| `private.parked_work_page(uuid,timestamp with time zone,uuid,integer)`                            | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.posted_action_needs_approval(uuid,text)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.posted_action_revision(uuid,uuid)`                                                       | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.posted_receipt_claim_current(uuid,uuid)`                                                 | INVOKER  | `postgres` (owner)                                 |
| `private.posted_refundable_balances(uuid,uuid)`                                                   | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.preposted_attempt_matches(uuid,uuid,text,bigint)`                                        | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.preposted_refund_matches(uuid,uuid)`                                                     | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.refund_allocations(uuid,uuid,bigint,jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.refundable_gift_lines(uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.release_unsent_posted_refund()`                                                          | INVOKER  | `postgres` (owner)                                 |
| `private.reserve_posted_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer)` | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.retry_identified_refunds()`                                                              | DEFINER  | `postgres` (owner)                                 |
| `private.unposted_refund_cash(uuid,uuid,text,uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.unreserved_refund_lines(uuid)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.valid_refund_lines(uuid,uuid,bigint,jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)` | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `request_gift_refund(uuid,bigint,jsonb,uuid,text,boolean)`                                        | INVOKER  | `authenticated`, `postgres` (owner)                |
| `tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean)`             | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamp with time zone,uuid,text)`         | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.auto_post_staged_gift(uuid,uuid)`                                                   | DEFINER  | `service_role`, `tenant_guard` (owner)             |
| `tenant_guard.claim_provider_operation(uuid,uuid,integer)`                                        | DEFINER  | `service_role`, `tenant_guard` (owner)             |
| `tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean)`                | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.decide_contribution_change_request(uuid,uuid,text,text,boolean)`                    | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)`                              | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)`                          | DEFINER  | `service_role`, `tenant_guard` (owner)             |
| `tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)`                                         | DEFINER  | `service_role`, `tenant_guard` (owner)             |
| `tenant_guard.reduce_deferred_refund(uuid,uuid,integer)`                                          | DEFINER  | `service_role`, `tenant_guard` (owner)             |
| `tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)`        | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean)`                      | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)`  | DEFINER  | `authenticated`, `tenant_guard` (owner)            |
| `tenant_guard.run_local_giving_reconciliation(uuid,uuid)`                                         | DEFINER  | `authenticated`, `tenant_guard` (owner)            |

Migration `20270109010000_wp8c2_staff_actions.sql` authorizes each command against the selected staff assignment. The existing provider worker uses the frozen connected account and records the provider ID. Signed refund evidence settles its reserved lines. Down closes enqueue and approval execution while preserving these records for the worker.

The unposted cash reader groups signed and staff evidence by refund ID. An incomplete snapshot holds further claims until its refund IDs and amounts reconcile. The owner-only trigger retries the affected snapshot review when refund membership changes on the same donation.
