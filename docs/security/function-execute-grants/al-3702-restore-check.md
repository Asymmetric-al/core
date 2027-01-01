## AL-3702 the check of Native books after a restore

| Function                                                                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.database_identity()`                                                                              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.record_native_books_started()`                                                                    | DEFINER  | `postgres` (owner)                      |
| `private.accounting_books_wait_for_check()`                                                                | DEFINER  | `postgres` (owner)                      |
| `private.native_books_hold(uuid, uuid, bigint)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.hold_native_books(uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner)                      |
| `private.native_refund_intent_holds(private.accounting_posting_intents)`                                   | INVOKER  | `postgres` (owner)                      |
| `private.native_opening_entry_holds(private.accounting_entries)`                                           | INVOKER  | `postgres` (owner)                      |
| `private.native_release_entry_holds(private.accounting_entries)`                                           | INVOKER  | `postgres` (owner)                      |
| `private.native_entry_faults(uuid, uuid, bigint, uuid, uuid)`                                              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.native_book_guards()`                                                                             | INVOKER  | `postgres` (owner)                      |
| `private.native_closed_month_refuses(uuid, uuid, bigint, date)`                                            | DEFINER  | `postgres` (owner)                      |
| `private.native_book_faults(uuid, uuid, bigint)`                                                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.native_book_check_progress(uuid, uuid, bigint)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_book_check_result(uuid, uuid, bigint, jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_book_check_shown(text, integer)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_book_check(uuid, uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_book_check(uuid, uuid)`                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.check_accounting_books(uuid, uuid, bigint, uuid, uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.check_accounting_books(uuid, uuid, bigint, uuid, uuid)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.confirm_accounting_book_check(uuid, uuid, bigint, text, boolean, boolean, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.confirm_accounting_book_check(uuid, uuid, bigint, text, boolean, boolean, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366840_al3702_restore_check.sql` adds three guarded human commands with their `public` wrappers. `read_accounting_book_check` needs `accounting.view` and leaves no row behind. `check_accounting_books` checks the next part of the entries, and `confirm_accounting_book_check` ends the check; both need `accounting.manage_setup`. The first writes one row of `private.accounting_book_check_parts`. The second writes one row of `private.accounting_book_checks` and one audit row, or nothing.

`private.hold_native_books` is for the operator who restores a database. Nobody but the owner may call it, so no request and no server key can put books on hold or take a hold away.

Four functions are definers that the guard may call or that run for it. `private.database_identity()` takes no argument and answers one text, the system identifier of the database server, the timeline of its write-ahead log and the number of this database. `private.native_entry_faults` and `private.native_book_faults` read posted gifts, the audit log and the catalog, which the guard does not read; `private.native_closed_month_refuses` tries to store an entry in a closed month and always takes it back. The last three refuse any organization but the one entered. They answer identifiers, dates, amounts and codes, never a text or a digest of an entry and never a name.

The two trigger functions are definers and nobody may call them. One writes the first row when books start. The other refuses, for every role that writes, an entry or a period change in books that wait for the check.

The three helpers that compare a refund, an opening entry and a release from a restriction are for `private.native_entry_faults` alone, so nobody but the owner may call them.

The migration replaces five standing functions with the same owner, mode and grantees: `private.correction_answer(uuid, uuid, jsonb, text, text, date, date, date, text, text, tenant_guard.command_context)`, which now answers `waits_for_person` with the hold as its reason while the books wait, `private.native_period_admission(uuid, uuid, date, text, tenant_guard.command_context, text)`, `tenant_guard.change_accounting_period(uuid, uuid, text, date, bigint, text, uuid, uuid)`, `private.accounting_refund_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, jsonb, boolean, text)` and `tenant_guard.settle_bank_reconciliation(uuid, uuid, uuid, text, text, bigint, uuid, uuid)`. The last two only gain the question whether the books wait. No request role reads the two new tables, the service role included.
