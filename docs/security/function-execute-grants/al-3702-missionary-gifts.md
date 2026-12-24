## AL-3702 a gift toward a missionary posts to the program Fund

| Function                                                       | Security | EXECUTE grantees (exact) |
| -------------------------------------------------------------- | -------- | ------------------------ |
| `private.accounting_program_fund(uuid, uuid, uuid, uuid)`      | INVOKER  | `postgres` (owner)       |
| `private.accounting_fund_is_for(uuid, uuid, uuid, uuid, uuid)` | INVOKER  | `postgres` (owner)       |

Migration `20270357371000_al3702_missionary_gifts.sql` adds no command and gives no role a new right. Only `postgres`-owned definers call the two functions. The first says which program Fund the mapping in force gives a missionary. The second is part of a check at commit.

The migration adds `missionary_id` to `private.accounting_effect_lines` and `private.accounting_entry_lines`. The grants on both tables stay as they are: `tenant_guard` has `SELECT` and `INSERT`. The column says toward which missionary a gift line was given. No answer, audit row or error holds it, because a person who reads the books may not be allowed to know the worker. `private.native_entry_shown` answers `toward_missionary`, yes or no.

It replaces these functions with the same owner, mode and grantees: `private.accounting_line_terms`, `private.accounting_gift_line_terms`, `private.accounting_terms_sets`, `private.accounting_terms_line`, `private.accounting_policy_content`, `private.accounting_gift_kind`, `private.accounting_gift_content`, `private.accounting_gift_admission`, `private.accounting_posting_intent_complete`, `private.accounting_release_candidate`, `private.native_entry_content`, `private.native_entry_reversed_lines`, `private.native_entry_request`, `private.native_entry_check`, `private.post_native_entry`, `private.accounting_entry_complete`, `private.accounting_release_complete`, `private.native_entry_shown`, `tenant_guard.admit_posted_gift_to_accounting`, `tenant_guard.create_accounting_release`, `tenant_guard.read_accounting_donor_terms` and `tenant_guard.decide_accounting_donor_terms`.
