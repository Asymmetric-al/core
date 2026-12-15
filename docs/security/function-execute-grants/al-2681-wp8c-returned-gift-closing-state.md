## AL-2681 WP8c returned gift closing state

| Function                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------- | -------- | --------------------------------------- |
| `close_returned_staged_gift(uuid,uuid)`                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `private.lock_staged_gift_payment(uuid,uuid)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_resend_has_source(uuid,uuid)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.returned_staged_gift_closed(uuid,uuid)`           | INVOKER  | `postgres` (owner)                      |
| `private.settle_returned_staged_gift(uuid,uuid,text,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.close_returned_staged_gift(uuid,uuid)`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270202010000_al2681_returned_gift_closing_state.sql` adds these six functions. It closes an unposted line-based gift whose whole amount went back as `refunded`, or `voided` when a lost dispute took part of it, and reopens it when a confirmed refund fails or a lost dispute is won. It patches `private.apply_refund_evidence`, `private.queue_receipt_resend`, `platform.set_tenant_status(uuid, text, text)`, `tenant_guard.reduce_deferred_dispute`, `tenant_guard.resolve_gift_hold` and `tenant_guard.auto_post_staged_gift` by text; their owners, modes and grants do not change. Its rollback restores those six definitions and drops the six functions.
