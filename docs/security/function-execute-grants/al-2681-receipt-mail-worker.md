## AL-2681 receipt mail worker

| Function                                                                   | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.defer_receipt_target(uuid, uuid, uuid, text)`                     | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text)`       | INVOKER  | `postgres` (owner), `service_role`     |
| `private.queue_financial_receipt_reissue()`                                | DEFINER  | `postgres` (owner)                     |

Migration `20270218010000_al2681_receipt_mail_worker.sql` creates the first three functions with an empty `search_path`. It revokes `EXECUTE` on each from `PUBLIC`, `anon`, `authenticated` and `service_role`, grants the private writer to `tenant_guard` only, and grants both entries to `service_role`. The `tenant_guard` entry is owned by `tenant_guard` and enters the organization the public entry read from the staged gift's mail anchor before it calls the private writer, which checks that organization again.

The migration replaces `private.queue_financial_receipt_reissue()` whole with `CREATE OR REPLACE`. It keeps its signature, owner, security mode, volatility, `PARALLEL UNSAFE`, empty `search_path` and grants, so no grant changes. New first, money and source-correction receipts are written released instead of held; rows already held stay held.
