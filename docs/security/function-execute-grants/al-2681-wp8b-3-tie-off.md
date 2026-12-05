## AL-2681 automatic posting and receipt delivery

| Function                                                                       | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `private.limit_auto_post_lock_wait(timestamptz)`                               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                               | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`     | INVOKER  | `postgres` (owner), `service_role`     |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)` | INVOKER  | `postgres` (owner), `service_role`     |

`20261221010000_auto_post_failure_recovery.sql` rechecks eligibility under the posting locks and caps each subsequent wait at the time left in the handler's budget. The helper reads the clock and sets the transaction-local lock timeout.

`20261221010100_receipt_claim_refund.sql` checks the first receipt claim and take-up under a gift lock that conflicts with a refund update. Its settle identifies the latest claim by timestamp and keeps a late provider success.
