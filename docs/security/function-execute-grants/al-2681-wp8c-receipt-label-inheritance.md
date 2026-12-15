## AL-2681 WP8c receipt label inheritance

| Function                                                                         | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.process_receipt_reissues(integer)`                                      | INVOKER  | `postgres` (owner)                 |
| `private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270192010000_al2681_receipt_label_inheritance.sql` replaces both functions whole and keeps their owner `postgres`, `SECURITY INVOKER`, volatility, `PARALLEL UNSAFE` and empty `search_path`. It restates their grants explicitly: `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` on `private.process_receipt_reissues(integer)`, and from `PUBLIC`, `anon`, `authenticated` and `service_role` on `private.book_gift_effect(...)`, which keeps its `tenant_guard` grant. No grant changes.

When the label worker gives a label row its successor, it takes over an unsent first or money reason from the receipt row whose successor is the label row's predecessor (a mail-only row, or an earlier label row), and marks that row `superseded`; the label row keeps its predecessor and its own disposition, so the label mail path is unchanged. It locks that row with `SKIP LOCKED` after the gift lock and the label row, and leaves the label row for the next pass when another session holds it. `private.book_gift_effect` no longer inserts into `private.refund_receipt_corrections`; it still locks the same receipt logs `FOR NO KEY UPDATE NOWAIT`, so a money write fails with `55P03` while another session holds them. The table, its RLS, grants and keys are unchanged.
