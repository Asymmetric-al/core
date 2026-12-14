## AL-2681 WP8c receipt obligation writers

| Function                                                         | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.queue_financial_receipt_reissue()`                      | DEFINER  | `postgres` (owner)                 |
| `private.register_reissued_receipt_delivery()`                   | DEFINER  | `postgres` (owner)                 |
| `public.receipt_file_reissue_pending(public.gift_receipt_files)` | DEFINER  | `postgres` (owner), `service_role` |
| `private.check_reissued_receipt_open()`                          | DEFINER  | `postgres` (owner)                 |

Migration `20270191010000_al2681_receipt_obligation_writers.sql` replaces the four functions whole and keeps their owner `postgres`, `SECURITY DEFINER`, volatility, `PARALLEL UNSAFE` and empty `search_path`. It restates their grants explicitly: `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` on the three private trigger functions, and from `PUBLIC`, `anon`, `authenticated` and `tenant_guard` on `public.receipt_file_reissue_pending`, which keeps its `service_role` grant. No grant changes.

The facts trigger `receipt_financial_projection` still fires for `correction`, `refund` and `dispute` facts, and a new trigger `receipt_obligation_projection` runs the same function for `initial` and `void` facts. The function keeps today's label insert for corrections, refunds and disputes, and records the receipt each money fact owes as a mail-only row of `private.receipt_reissues` (no predecessor, the new fact as successor, an explicit reason, completed, disposition `held`): `first` for an eligible online posting, `money` for a positive refund or dispute and for a correction that changes the total, `source_correction` for any other correction. A void records nothing and closes older unsent mail-only rows as `not_due`; each new row closes older sendable mail-only rows as `superseded`, locking them only with `SKIP LOCKED`. A label row, which has a predecessor, is never changed here. The delivery registration refuses a held row, and the two readers that match a queue row by successor now match only rows with a predecessor, so no mail is sent and nothing a person sees changes.
