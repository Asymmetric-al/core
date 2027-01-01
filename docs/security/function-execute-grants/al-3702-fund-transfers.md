## AL-3702 money moves from one Fund to another

| Function                                                                                                     | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.native_moved_restriction(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_transfer_compares(uuid, uuid, bigint, jsonb)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_transfer_entry(jsonb)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_transfer_problems(private.accounting_entries, jsonb, boolean, tenant_guard.command_context)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.post_fund_transfer(uuid, uuid, jsonb, text, uuid, uuid)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_fund_transfer(uuid, uuid, jsonb)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.post_fund_transfer(uuid, uuid, jsonb, text, uuid, uuid)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.preview_fund_transfer(uuid, uuid, jsonb)`                                                            | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366841_al3702_fund_transfers.sql` adds two guarded human commands with their `public` wrappers. Both need `accounting.manage_setup`, the capability that posts an entry by hand. `preview_fund_transfer` writes nothing. `post_fund_transfer` writes one entry with its four lines and one audit row, or nothing. An organization that asks for two people cannot move money: it is refused with `second_person_needed`, as an entry by hand is.

Money under a donor restriction moves only when the person also holds `accounting.confirm_policy`, the capability that decides donor terms, and says that the donors of both Funds asked for the same. That statement needs a fresh staff proof, as deciding donor terms does; the preview and every other move need none. The audit row holds that answer (`same_terms`), the amount and IDs, never the reason or the donors' words. Money that goes back to the Fund it came from needs neither, and its audit row says nothing about terms. A reversal can't say it, so one that would take restricted money to another Fund again is refused (`transfer_again`).

Restricted money given toward missionaries stays where it is (`missionary_money_stays`): a line of the books doesn't say whose it is, and no answer may tell. A missionary's Fund, a Fund of the system and a Fund or an account of another organization or legal entity are all answered as unknown.

The four private invokers write nothing and read with the rights of the caller, so `tenant_guard` sees the entered organization only.

When a transaction commits, `private.accounting_entry_restrictions_complete()` refuses, for every role that writes, a move that isn't one amount between two Funds on one account, that loses or changes its restriction, that moves restricted money given toward missionaries, or that takes a restriction below 0.00 on its own or a later date.

The migration replaces these functions with the same owner, mode and grantees: `private.accounting_account_roles`, `private.accounting_entry_restrictions_complete`, `private.native_book_check_result`, `private.native_book_faults`, `private.native_books_waiting_for`, `private.native_entry_check`, `private.native_entry_faults`, `private.native_entry_request_within`, `private.native_entry_role_problem`, `private.native_origin_of_correction`, `private.native_release_entry`, `private.native_restriction_ends`, `private.native_restriction_problems`, `private.post_native_entry`, `tenant_guard.preview_accounting_entry`, `tenant_guard.read_accounting_entries` and `tenant_guard.read_accounting_entry`.
