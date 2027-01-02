## AL-3702 named entries: an entry that says which gift it is about

| Function                                                                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.accounting_gift_parts(uuid, uuid, bigint, uuid[], integer[], boolean)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_goods_and_days_hold(uuid, uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_history_gifts(uuid, uuid, bigint, uuid[], date)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_history_lines(uuid, uuid, bigint, jsonb)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_moved_lines(uuid, uuid, bigint, jsonb)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_asked(jsonb)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_check(tenant_guard.command_context, uuid, jsonb)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_evidence(private.accounting_entries)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_expense_valid(jsonb)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_lines_hold(uuid, uuid, text, text, uuid)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_problems(private.accounting_entries, jsonb, jsonb, jsonb[])`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_restriction_known(uuid, uuid, date, timestamp with time zone, uuid, jsonb, uuid, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_named_shown(uuid, uuid, bigint, jsonb, jsonb)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_standing(uuid, uuid, bigint, integer[])`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_posted_terms(uuid, uuid, uuid, timestamp with time zone)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_subjects(private.accounting_entries, jsonb)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_subject_content(private.accounting_entry_subjects)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_subject_holds()`                                                                               | DEFINER  | `postgres` (owner)                      |
| `private.accounting_subject_roles()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_subjects_digest(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.post_named_entry(uuid, uuid, jsonb, text, uuid, uuid)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.preview_named_entry(uuid, uuid, jsonb)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_named_entry_choices(uuid, uuid, uuid, uuid)`                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.post_named_entry(uuid, uuid, jsonb, text, uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_named_entry(uuid, uuid, jsonb)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_named_entry_choices(uuid, uuid, uuid, uuid)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357367004_al3702_named_entries.sql` adds two guarded human commands and one guarded read with their `public` wrappers. All three need `accounting.manage_setup`, the capability that posts an entry by hand. `read_named_entry_choices` and `preview_named_entry` write nothing. `post_named_entry` writes one entry with its lines, one row in `private.accounting_entry_subjects` for each line that is about a gift, and one audit row, or nothing. An organization that asks for two people is refused with `second_person_needed`, as an entry by hand is.

A person says which gift, how much and why. Core builds the lines. A condition that was met and money that was passed on keep the Fund, the terms and the support assignment of the gift's own entry, of its booked corrections or of the opening, and never take more than the gift still has in its liability. A gift from another system is booked once, as Giving would have booked it: for its own amount and on the terms that the organization decided for its Fund. Nobody answers for it here. A person cannot type a line on one of these accounts: `post_accounting_entry` refuses it and says where to go.

For goods from another system, `read_named_entry_choices` says whether any part needs an asset and which account holds goods to pass on. At commit and after a restore, the books check each part against the decision it was booked under. Goods held on a liability need an asset. Passing them on for others takes them from the account that received them.

`private.accounting_entry_subjects` holds IDs, what was given, how it was valued and whether the gift was goods. The guard may read and add rows of the entered organization; nobody can change or remove one. It never says toward whom a gift was. Neither does an answer, an error, an audit row or a digest: the audit row holds the act and the digest of the subjects.

`private.accounting_history_gifts` and `private.accounting_subject_holds` are definers, because the guard may not read the lines of a posted gift. The first refuses any organization but the entered one and answers IDs, Funds, dates, amounts and the donor terms of a line; the missionary of a line goes only into the lines of the entry. The second is a trigger that no role may call. When a transaction commits it refuses, for every role that writes, a subject that doesn't belong to its line, its gift or its opening, one that takes more than the gift has, a gift from another system that isn't booked as Giving has it today, goods that stand against a bank account, an entry dated before its gift, and a digest that differs. `private.accounting_goods_and_days_hold` answers the rules on goods and on days for the trigger and for the check after a restore, so that both ask the same.

The migration changes these functions by exact text and keeps their owner, mode and grantees: `private.accounting_entry_complete`, `private.accounting_entry_restrictions_complete`, `private.accounting_gift_standing`, `private.accounting_line_terms`, `private.accounting_refund_candidate`, `private.accounting_store_entry`, `private.accounting_terms_sets`, `private.close_gifts`, `private.native_entry_check`, `private.native_entry_faults`, `private.native_line_restrictions`, `tenant_guard.decide_accounting_donor_terms`, `tenant_guard.open_opening_file` and `tenant_guard.read_accounting_entry`.

`tenant_guard.decide_accounting_donor_terms` stays the one writer of donor terms. It now also takes the key `no_words_saved` for a Fund that has no gift under it yet, so that a gift from another system or a first restriction doesn't have to wait for a gift in Giving. The row then names no gift line, and a constraint allows that for this key only. Without a gift line it refuses the Funds that Core keeps for its own use with `terms_not_found`.
