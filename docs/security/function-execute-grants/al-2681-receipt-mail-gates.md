## AL-2681 receipt mail gates

| Function                                                                   | Security | EXECUTE grantees (exact)                           |
| -------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.receipt_target_admission(uuid, uuid)`                             | INVOKER  | `postgres` (owner)                                 |
| `private.due_receipt_targets(integer)`                                     | INVOKER  | `postgres` (owner)                                 |
| `private.register_receipt_target_delivery()`                               | DEFINER  | `postgres` (owner)                                 |
| `authz.receipt_target_log_current(uuid, uuid)`                             | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `authz.receipt_target_withhold(uuid, uuid)`                                | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `authz.reissued_receipt_owed(uuid, uuid)`                                  | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `private.queue_financial_receipt_reissue()`                                | DEFINER  | `postgres` (owner)                                 |
| `private.process_receipt_reissues(integer)`                                | INVOKER  | `postgres` (owner)                                 |
| `private.due_receipt_reissues(integer)`                                    | INVOKER  | `postgres` (owner)                                 |
| `private.check_reissued_receipt_open()`                                    | DEFINER  | `postgres` (owner)                                 |
| `private.register_reissued_receipt_delivery()`                             | DEFINER  | `postgres` (owner)                                 |
| `public.mail_delivery_sweep(integer, text, text)`                          | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)` | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.receipt_attempt_can_project(uuid, uuid)`                           | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |

Migration `20270217010000_al2681_receipt_mail_gates.sql` creates the first six functions, owned by `postgres` with an empty `search_path`. It revokes `EXECUTE` on each from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`, then grants the three `authz` helpers to `service_role` and `tenant_guard`, which the claim and the receipt projection run as. The trigger `open_receipt_target` on `public.email_send_logs` runs `private.register_receipt_target_delivery()` after a receipt log with metadata `receipt_target` is inserted.

The migration replaces the other eight functions whole with `CREATE OR REPLACE`. Each keeps its signature, owner, security mode, volatility, `PARALLEL UNSAFE`, empty `search_path` and grants, so no grant changes.

A queued receipt mail opens, claims and shows on the gift only against its exact current version and file. The sweep closes stale rows and lists released ones, and the release hold stays closed. A log without the new marker keeps every check it had.
