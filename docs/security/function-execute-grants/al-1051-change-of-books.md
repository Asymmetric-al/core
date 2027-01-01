## AL-1051 a change of the books of a Legal Entity

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_accounting_book_changes(uuid, uuid)`                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_book_changes(uuid, uuid)`                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid, bigint)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid, bigint)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid, date, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid)`                         | INVOKER  | none (dropped)                          |
| `tenant_guard.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid)`                   | DEFINER  | none (dropped)                          |
| `public.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid)`                   | INVOKER  | none (dropped)                          |
| `tenant_guard.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid)`             | DEFINER  | none (dropped)                          |
| `private.outside_books_refusal(uuid, uuid)`                                                              | INVOKER  | none (dropped)                          |
| `private.outside_books_refusal(uuid, uuid, bigint)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.outside_books_company_refusal(uuid, uuid, text, text, text[])`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.outside_books_current(uuid, uuid)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_change_refusal(uuid, uuid, text, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.books_change_days_ahead()`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.books_change_earliest_day(uuid, uuid, bigint, date)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_books_line(uuid, uuid)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_zone(uuid, uuid, date)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_accounting_books_line()`                                                                  | DEFINER  | `postgres` (owner)                      |
| `private.keep_gift_change_days()`                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.accounting_books_occurrences(uuid, uuid)`                                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366842_al1051_change_of_books.sql`. `read_accounting_book_changes` is new. Its first statement enters the organization and asks for `accounting.view`; it writes nothing. It answers which sets of books a Legal Entity has had, has and will have, and how many gifts, changes of gifts, processing fees and payouts belong to each, as counts and sums. It names no donor, gift or missionary, and of an outside company only what `read_accounting_connection` already shows: its name and the end of its ID.

`begin_accounting_connection` and `confirm_accounting_connection` are dropped and created again in one transaction with arguments added at the end that have defaults: the books that a sign-in is to replace, and the first day and the reason of the change. Both still ask for `accounting.manage_setup` first, and beginning also for a fresh proof. A caller that leaves the new arguments out gets what it got before: books that exist are refused.

`private.accounting_books_occurrences` is a definer because the day of a refund or a dispute comes from `private.gift_change_days`, on which no role has a grant. It refuses any organization but the one entered, writes nothing, and returns the ID, day, currency and amount of each occurrence with the set of books it belongs to; only `read_accounting_book_changes` asks it, and passes on the counts and sums alone. All other private functions that a role may call run as their caller. The guard needs EXECUTE on the existing `private.accounting_opening_zone` because `private.accounting_books_line` reads the time zone of a Native opening when the destination has none.

`private.keep_gift_change_days` records the day in `private.gift_change_days` after either of two inserts. For `public.posted_gift_entries` it reads the newly posted refund and dispute entries. A dispute still being decided waits for the decision. For `private.gift_dispute_steps` it takes a loss or a win after a loss with line shares and reads `private.effective_gift_dispute_steps` for that organization, dispute and step. It matches the posted gift by donation within the same organization. Both triggers take the organization from the inserted data. The function runs as a definer because `private.gift_change_happened_at` reads refund and dispute records the guard cannot read and only `postgres` may run it. No application role can call the trigger function directly.

`private.check_accounting_books_line` runs at the commit of a change of books, when the role of the command may no longer be in force. It reads the books of that Legal Entity alone and can only refuse the change. Only the trigger can invoke it.

`private.gift_refund_answers` keeps its owner, mode and grantees. While Giving posts a refund or its return, the function can use the claimed message only if the refund row already names it as both the last event and the accepted debit or return. Giving marks that message processed after posting.

The migration also preserves the owner, mode and grantees of `private.native_books_path_refusal`, `private.native_books_waiting_for`, `tenant_guard.prepare_native_books`, `tenant_guard.approve_native_books`, `tenant_guard.read_accounting_connection`, `tenant_guard.consume_accounting_connection`, `tenant_guard.place_accounting_login` and `tenant_guard.stage_accounting_connection`.

`private.gift_change_days` is new. It has row level security, no policy and no grant, and its rows can't be changed or deleted. No other table's grants change.
