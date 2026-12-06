## AL-2681 WP8b automatic posting and receipt delivery

| Function                                                                                    | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.auto_post_refund_or_deferred(uuid, uuid, uuid)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.limit_auto_post_lock_wait(timestamptz)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                                            | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)`              | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_apply_event(jsonb)`                                                   | DEFINER  | `postgres` (owner), `service_role`     |
| `public.mail_inbound_store(jsonb)`                                                          | DEFINER  | `postgres` (owner), `service_role`     |
| `private.mail_addresses_scrub(integer, integer)`                                            | INVOKER  | `postgres` (owner)                     |
| `private.mail_delivery_apply_status(uuid, uuid, text, text, timestamptz, text)`             | INVOKER  | `postgres` (owner)                     |
| `private.mail_error_needs_scrub(text)`                                                      | DEFINER  | `postgres` (owner), `service_role`     |
| `public.correction_receipt_latest_attempt(uuid, uuid)`                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_open(uuid, jsonb)`                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_repair(uuid, text, text, uuid)`                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.claim_correction_receipt_snapshot(uuid, uuid, uuid, text, jsonb, boolean, integer)` | DEFINER  | `postgres` (owner), `service_role`     |

`20261221010000_auto_post_failure_recovery.sql` rechecks eligibility under the posting locks and caps each subsequent wait at the time left in the handler's budget. `private.limit_auto_post_lock_wait` reads the clock and sets the transaction-local lock timeout. Both the posting and recovery paths call `private.auto_post_refund_or_deferred` to check the donation's refund attempts and deferred payment events under the current tenant's permissions.

`20261221010100_receipt_claim_refund.sql` checks the first receipt claim and take-up under a gift lock that conflicts with a refund update. Its settle identifies the latest claim by timestamp and keeps a late provider success.

`20261221010200_mail_event_outcomes.sql` preserves these functions' grants.
Both `public.mail_delivery_apply_event` and `public.mail_inbound_store` acquire the same transaction-level advisory lock for the signed event ID before looking up a delivery or an inbound message. The outbound function matches an older ID by event type and applies provider failures to the current receipt. The replacement `public.mail_delivery_open` and `public.mail_delivery_repair` preserve that failure when reopening or repairing a receipt sends no mail. An owner replay preserves another event's organization
conflict. The scrub reports its batches. The separate Release query counts
other historical metadata after commit.

The owner-only status writer serves the webhook and the migration's historical
correction. The private error-text predicate returns a boolean and takes no
table input. Service-role writes to delivery logs evaluate it to maintain the
partial index of diagnostics needing cleanup.

Correction snapshot claims read the last attempt in the resend chain. A failed parent cannot hide its bounced successor when their request timestamps tie.
