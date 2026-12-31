## AL-3702 one order of locks for the books, and a faster opening page

| Function                                            | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_gifts_before(uuid, uuid, date)` | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366771_al3702_books_locks_and_speed.sql` adds no command and no table, and changes no answer about what Giving wrote before.

`private.accounting_gifts_before` says how many gifts of one Legal Entity dated before a day still had money in each Fund that Giving names, and how much. It is a definer because `tenant_guard` does not read gift lines, and it refuses any organization but the one entered. A row without a Fund stands for all gifts given directly to missionaries together. Only `tenant_guard.read_opening_package` calls it, which showed the same figures before. For gifts with a refund, a dispute or a correction it asks `private.accounting_gifts_left`.

`private.native_package_findings` is dropped and created again in the same transaction with a fourth argument: the disputes of the package, when the caller has already worked them out. Owner, mode and grantees are the same. Only `tenant_guard` and `postgres` may call it, so nobody can hand over disputes of their own.

`private.book_gift_effect_entries` gives the entries of a refund, a lost dispute and their return the time they were written under the lock of the gift. Until now they had the time their transaction started, which can be before a change they waited for. Its arguments, owner and mode stay the same, and `postgres` and `tenant_guard` are still the only roles that may call it.

These functions are replaced with the same arguments, owner, mode and grantees: `private.book_gift_effect_entries`, `private.post_native_entry`, `private.accounting_gifts_left`, `private.provider_time`, `private.provider_dispute_days`, `private.gift_dispute_days`, `private.gift_refund_answers`, `private.gift_refund_made_at`, `private.gift_change_happened_at`, `tenant_guard.create_accounting_release` and `tenant_guard.read_opening_package`.
