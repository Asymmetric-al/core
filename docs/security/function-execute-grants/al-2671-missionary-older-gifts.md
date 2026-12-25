## AL-2671 a missionary's older gifts in one pass

| Function                                            | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------- | -------- | ----------------------------------- |
| `private.donor_named_to_worker(public.donors,uuid)` | INVOKER  | `postgres` (owner)                  |
| `public.missionary_own_legacy_gifts()`              | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357365700_al2671_missionary_older_gifts.sql` replaces both functions in place. Their signatures, owners, grants, volatility, parallel marks and empty search paths stay as `20270146010000_al2671_a4_sql_follow_ups.sql` set them, and the reader is still scoped by `private.require_caller_missionary_worker()`. The reader takes the gifts, their corrections, the partners and the funds as sets instead of calling `private.legacy_gift_worker_view` for each gift, and answers the same rows; `SET jit = off` is new on it. The naming rule is the same expression in PL/pgSQL.
