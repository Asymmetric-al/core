## AL-2681 WP8c returned gift closing state

| Function                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------- | -------- | --------------------------------------- |
| `close_returned_staged_gift(uuid,uuid)`                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `private.lock_staged_gift_payment(uuid,uuid)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_resend_has_source(uuid,uuid)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.returned_staged_gift_closed(uuid,uuid)`           | INVOKER  | `postgres` (owner)                      |
| `private.settle_returned_staged_gift(uuid,uuid,text,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.close_returned_staged_gift(uuid,uuid)`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270202010000_al2681_returned_gift_closing_state.sql` adds these six functions. It closes an unposted line-based gift whose whole amount went back as `refunded`, or `voided` when a lost dispute took part of it, and reopens it when a confirmed refund fails or a lost dispute is won. It patches `private.apply_refund_evidence`, `private.queue_receipt_resend`, `platform.set_tenant_status(uuid, text, text)`, `tenant_guard.reduce_deferred_dispute`, `tenant_guard.resolve_gift_hold` and `tenant_guard.auto_post_staged_gift` by text; their owners, modes and grants do not change. Migration `20270210010000_al2681_returned_gift_closing_follow_up.sql` patches `tenant_guard.resolve_gift_hold` again by text; its owner, mode and grants do not change either.

To roll both back, run `rollback_20270210010000_al2681_returned_gift_closing_follow_up.sql` first. It puts back the `tenant_guard.resolve_gift_hold` definition that `20270202010000` left. Then run `rollback_20270202010000_al2681_returned_gift_closing_state.sql`. It restores the six patched definitions and drops the six functions. It also reopens every unposted line-based gift that the migration voided for a lost dispute: each goes back to `needs_review` with the reason `held` and gets one `audit_logs` entry (`staged_gift_reopened_after_reversal`, trigger `rollback`, no actor).

Migration `20270357368000_al2671_returned_gift_reason.sql` gives `private.settle_returned_staged_gift` one sentence for every gift it closes as `voided` and corrects the rows that hold an earlier one. Its owner, mode and grants do not change. Its rollback file restores the function and leaves the rows.
