## AL-2681 WP8b receipt restriction and reissue

| Function                                                                  | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.check_reissued_receipt_open()`                                   | DEFINER  | `postgres` (owner)                                 |
| `private.consume_receipt_resend_authorization()`                          | DEFINER  | `postgres` (owner)                                 |
| `private.due_receipt_reissues(integer)`                                   | INVOKER  | `postgres` (owner)                                 |
| `private.enqueue_worker_receipt_reissues()`                               | DEFINER  | `postgres` (owner)                                 |
| `private.hold_restricted_gift_lines(uuid,uuid,boolean)`                   | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.open_gifts_for_worker_party(uuid,uuid)`                          | INVOKER  | `postgres` (owner), `tenant_guard`                 |
| `private.scan_receipt_reissue_rollout(integer)`                           | INVOKER  | `postgres` (owner)                                 |
| `private.process_receipt_reissues(integer)`                               | INVOKER  | `postgres` (owner)                                 |
| `private.publication_safe_receipt_lines(uuid,jsonb)`                      | INVOKER  | `postgres` (owner)                                 |
| `private.queue_financial_receipt_reissue()`                               | DEFINER  | `postgres` (owner)                                 |
| `private.receipt_facts_need_reissue(public.gift_receipt_facts)`           | INVOKER  | `postgres` (owner)                                 |
| `authz.receipt_version_obsolete(uuid,uuid,text)`                          | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `authz.reconciled_receipt_parent_accepted(uuid,uuid)`                     | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.record_receipt_non_delivery(uuid,uuid,text,text,text,uuid,uuid)` | DEFINER  | `postgres` (owner), `tenant_guard`                 |
| `private.register_reissued_receipt_delivery()`                            | DEFINER  | `postgres` (owner)                                 |
| `private.reissue_delivery_disposition(uuid,uuid,uuid)`                    | INVOKER  | `postgres` (owner)                                 |
| `authz.reissued_receipt_still_due(uuid,uuid)`                             | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.authorize_receipt_resend(uuid,uuid,text,text,text)`               | INVOKER  | `postgres` (owner), `authenticated`                |
| `public.receipt_donor_has_accepted(uuid,uuid,uuid)`                       | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.receipt_worker_label(uuid,uuid,text)`                            | INVOKER  | `postgres` (owner)                                 |
| `private.receipt_projection_digest(uuid,jsonb)`                           | INVOKER  | `postgres` (owner)                                 |
| `public.receipt_file_frozen_projection(public.gift_receipt_files)`        | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.receipt_file_reissue_pending(public.gift_receipt_files)`          | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.receipt_resend_authorized(uuid,uuid,uuid)`                        | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `tenant_guard.authorize_receipt_resend(uuid,uuid,text,text,text)`         | DEFINER  | `tenant_guard` (owner), `authenticated`            |
| `private.serialize_receipt_fact_version()`                                | DEFINER  | `postgres` (owner)                                 |
| `public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)`      | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |

Migration `20270112010000_wp8b_3_p6_receipt_reissue.sql` installs the caller-authenticated command. It verifies an active receipt manager and privately records the evidence against the exact delivery. The service role reads authorization and file state through the stored tenant, donor, gift and delivery. File and mail workers use their existing scheduled entry points. Private tables have no Data API grants. Both mail claim roles already have schema USAGE on `authz`, where the three receipt-eligibility checks execute as `postgres`. The Data API does not expose that schema.

Existing function definitions retain their owners, execution grants, security modes, search paths, volatility and parallel marks. The migration also extends the posted financial claim check for the worker-restricted version. It requires the WP8c Piece 7a financial claim definition.

For an implicit receipt follow-up, `private.require_mail_source(uuid,uuid,jsonb)` checks the newest childless attempt. If its status is failed, not sent or suppressed at that lookup, the guard takes a key-share lock on it before locking the donation. Its EXECUTE grants are recorded in the gateway anchors fragment.

The posting trigger requires zero on every void receipt line. A financial successor withholds a correction receipt claim. A label-only reissue permits a later correction with a fresh email snapshot.
