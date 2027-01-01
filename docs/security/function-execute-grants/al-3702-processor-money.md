## AL-3702 what stands at the payment processor

| Function                                                       | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_processor_money(uuid, uuid)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_processor_money(uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_payout_in_books(uuid, uuid, uuid, text)`   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_processor_money(uuid, uuid, bigint, date)` | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270358100400_al3702_money_at_the_processor.sql`. One read is new. Its first statement enters the organization and asks for `accounting.view`, the right for every other reading of the books. It writes nothing. The two private functions run as their caller, so the guard sees only what its own rights show.

It replaces `tenant_guard.read_payout` with the same owner, mode and grantees. That answer gets one more key, `in_books`: which steps of a payout the books hold.

No table's grants change. The answer holds sums, counts and codes, never a donor, a gift or a movement's ID. It names the Funds of the books, and a missionary's Fund comes back without its name (`private.accounting_funds_named`).
