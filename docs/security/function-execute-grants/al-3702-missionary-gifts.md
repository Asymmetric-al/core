## AL-3702 a gift toward a missionary posts to the program Fund

| Function                                                       | Security | EXECUTE grantees (exact) |
| -------------------------------------------------------------- | -------- | ------------------------ |
| `private.accounting_program_fund(uuid, uuid, uuid, uuid)`      | INVOKER  | `postgres` (owner)       |
| `private.accounting_fund_is_for(uuid, uuid, uuid, uuid, uuid)` | INVOKER  | `postgres` (owner)       |

Migration `20270357371000_al3702_missionary_gifts.sql` adds no command and gives no role a new right. It takes one away: see the last paragraph. Only `postgres`-owned definers call the two functions. The first says which program Fund the mapping in force gives a missionary. The second is part of a check at commit.

The migration adds `missionary_id` to `private.accounting_effect_lines` and `private.accounting_entry_lines`. The grants on both tables stay as they are: `tenant_guard` has `SELECT` and `INSERT`. The column says toward which missionary a gift line was given. No answer, audit row or error holds it, because a person who reads the books may not be allowed to know the worker. `private.native_entry_shown` answers `toward_missionary`, yes or no.

It replaces these functions with the same owner, mode and grantees: `private.accounting_line_terms`, `private.accounting_gift_line_terms`, `private.accounting_terms_sets`, `private.accounting_terms_line`, `private.accounting_policy_content`, `private.accounting_gift_kind`, `private.accounting_gift_content`, `private.accounting_gift_admission`, `private.accounting_release_candidate`, `private.accounting_mapping_resolution`, `private.accounting_posting_intent_complete`, `private.native_entry_content`, `private.native_entry_reversed_lines`, `private.native_entry_request`, `private.native_entry_check`, `private.post_native_entry`, `private.accounting_entry_complete`, `private.accounting_release_complete`, `private.native_entry_shown`, `tenant_guard.admit_posted_gift_to_accounting`, `tenant_guard.create_accounting_release`, `tenant_guard.read_accounting_entry`, `tenant_guard.read_accounting_entries`, `tenant_guard.read_accounting_donor_terms` and `tenant_guard.decide_accounting_donor_terms`.

One function changes its mode: the trigger function `private.accounting_entry_closed()` is now a DEFINER, with the same owner and no EXECUTE for anybody. It compares the text of a new entry with its columns, and `tenant_guard`, which writes the entry, may no longer read that text.

`private.accounting_entries` gains `content_seal`, a random value in the text of every entry from `native_entry.v4` on. Without it the digest of an entry would tell which missionary a gift was toward: everything else in the text can be read, so a person could try each missionary. For the same reason `tenant_guard` loses `SELECT` on the table and gets it on each column except `content` and `content_seal`. Only `postgres` reads these two. The audit row of an entry no longer names the posting intent.
