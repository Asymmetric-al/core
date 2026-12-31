## AL-3702 openings: books that open with an organization's own balances

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_gift_changes_since(uuid, uuid, date)`              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_gift_changes_unfinished(uuid, uuid, date, uuid[])` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_gift_disputes(uuid, uuid, date)`                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_gifts_held(uuid, uuid, date, date)`                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_gifts_left(uuid, uuid, date, uuid[])`              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_complete()`                                | DEFINER  | `postgres` (owner)                      |
| `private.accounting_staged_gifts_left(uuid, uuid, date, uuid[])`       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.gift_change_happened_at(public.posted_gift_entries)`          | INVOKER  | `postgres` (owner)                      |
| `private.gift_dispute_days(public.gift_disputes)`                      | INVOKER  | `postgres` (owner)                      |
| `private.gift_refund_answers(private.gift_refunds)`                    | INVOKER  | `postgres` (owner)                      |
| `private.gift_refund_failed_at(private.gift_refunds)`                  | INVOKER  | `postgres` (owner)                      |
| `private.gift_refund_made_at(private.gift_refunds)`                    | INVOKER  | `postgres` (owner)                      |
| `private.native_books_path_refusal(uuid, uuid, boolean)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_entry_request_within(jsonb, integer)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_opening_lines(jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_package_attestation(text)`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_package_disputes(uuid, uuid, jsonb)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_package_findings(uuid, uuid, jsonb, jsonb)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_package_lines(jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_package_problem(jsonb)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.provider_dispute_days(uuid, text, boolean, text)`             | INVOKER  | `postgres` (owner)                      |
| `private.provider_time(jsonb)`                                         | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.keep_opening_file(uuid, uuid, uuid, text, text, uuid)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.open_opening_file(uuid, uuid)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.pending_opening_file(uuid, uuid)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_opening_package(uuid, uuid, bigint)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_opening_file(uuid, text, text, bigint)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.keep_opening_file(uuid, uuid, uuid, text, text, uuid)`         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.open_opening_file(uuid)`                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.pending_opening_file(uuid)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_opening_package(uuid, uuid, bigint)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_opening_file(text, text, bigint)`                        | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366130_al3702_openings.sql` adds five guarded human commands with their `public` wrappers. `read_opening_package` needs `accounting.view` and writes nothing. `keep_opening_file` needs `accounting.manage_setup` and writes one row and one audit row, or nothing. Saving and approving an opening have no command of their own: `prepare_native_books` and `approve_native_books` do both, with the same owner, mode, arguments and grantees as before.

The last three are the file commands of the private file store for the kind `opening_evidence`. `start_opening_file` and `pending_opening_file` need `accounting.manage_setup`. `open_opening_file` asks only for `admin.dashboard.access` at its start, because the file store itself judges the right to read and records every opening it allows or refuses. It gives a file only to a person who holds `accounting.manage_setup` and may act for the Legal Entity the file was kept for. Every answer of it leaves an audit row without a file name.

No request role reads `private.accounting_opening_files`, the service role included. Its rows never change and are never removed, for every role.

`private.accounting_gifts_held` answers yes or no: whether the entered organization holds a gift for one Legal Entity in a range of dates. It and `private.accounting_earlier_activity`, which now asks it, never say which gift. `private.accounting_gift_changes_since` answers yes or no in the same way: whether a refund, a dispute or another change of a gift happened on or after a day. `private.accounting_gift_changes_unfinished` lists the refunds and disputes that Core knows of and has not finished recording: the ID of the gift, its day, currency and posted ID if it has one, the day of the message (none while nobody knows it), whether it is a refund or a dispute and, for a dispute whose gift Giving gave up looking for, that it did and the days the provider began and stopped holding its money, nothing else. All of these, and the three below, read the entered organization only and refuse another one.

`private.accounting_gifts_left` gives what is left of each line of earlier gifts with its Fund, and `private.accounting_gift_disputes` the disputes on them: IDs, dates, states and amounts, no donor, no worker and nothing of a provider. `private.accounting_staged_gifts_left` gives the same for gifts that are not posted yet, from the split staff planned: the ID of the gift, a line number, a Fund and amounts. A gift without a complete split has no rows there. `private.native_package_disputes` works out from these how much of each open dispute a package has to carry in each Fund, for the refusal and for `read_opening_package` alike. `read_opening_package` shows a part of all four. The reasons, references and labels a person writes leave the database only through `read_opening_package`; no audit row and no error holds them. A Fund that serves one worker comes back without its name, and in the list of open disputes not at all. The share of a missionary comes back in the program Fund chosen for them, or as an amount alone while there is none, and never with the missionary (see [the dispute's program Fund](al-3702-dispute-program-fund.md)).

`private.gift_change_happened_at`, `private.gift_refund_made_at`, `private.gift_refund_failed_at`, `private.gift_dispute_days` and `private.provider_dispute_days` give the days on which the payment provider took the money of a refund, said that it had failed, began to hold the money of a dispute and decided it, from its own messages. `private.gift_refund_answers` reads those messages for one refund, and `private.provider_time` a time in them. Only `postgres` may call them, so only the definers above do, for rows of the organization that is entered.

`private.accounting_opening_complete()` is a trigger function and nobody may call it. When a transaction commits it refuses, for every role that writes, approved books whose opening entry is missing or differs from their package, and an opening entry without an approved package.

The migration replaces these functions with the same owner, mode and grantees: `private.accounting_earlier_activity`, `private.native_books_opening`, `private.native_books_waiting_for`, `private.native_entry_role_problem`, `private.native_entry_request`, `private.native_entry_check`, `private.post_native_entry`, `tenant_guard.read_accounting_books`, `tenant_guard.prepare_native_books` and `tenant_guard.approve_native_books`.
