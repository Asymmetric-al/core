## AL-2681 WP8c net initial receipt posting

| Function                                                                         | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270181010000_al2681_net_initial_receipt_posting.sql` switches `tenant_guard.auto_post_staged_gift` and `tenant_guard.approve_and_post_staged_gift` to call `private.finalize_preposted_gift_effects` after inserting posted gift lines and before allocating receipt numbers or inserting initial `gift_receipt_facts`, writing one net initial v1 receipt snapshot, refusing zero-net first issuance, and retiring the duplicate `staged_gifts_finish_disputes` and `staged_gifts_finish_preposted_refunds` triggers on `public.staged_gifts` in the same transaction. Both replaced functions restate all live catalog marks and keep unchanged owners and `EXECUTE` grants; `private.post_preposted_dispute_loss()` and `private.finish_preposted_refunds()` remain intact for contract release.
