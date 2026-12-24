## AL-3702 a release of gifts posts to the books Asym keeps

| Function                                                         | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_gift_line_credit(boolean, text, text, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_entry_source(uuid, uuid)`                        | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_release_part(uuid, uuid[])`                  | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_entry_released()`                            | DEFINER  | `postgres` (owner)                 |

Migration `20270357359000_al3702_post_released_gifts.sql` adds no command. `tenant_guard.create_accounting_release` still needs `accounting.release`; it now also posts one entry for each gift through `private.post_native_entry`, in the same transaction, or writes nothing.

`private.accounting_gift_line_credit` reads no rows: it says whether a gift line is income or a liability. `private.native_entry_source` reads the entered organization's release of one entry and answers the contribution's identifier, the release's identifier and its number. No donor's name and no worker's name is in an answer. `private.accounting_release_part` says how many of the gifts it is given fit in one release, and which limit stops it. It is a definer because the guard does not read gift lines; it refuses any organization but the one entered and answers numbers and a reason only. `private.accounting_entry_released()` is a trigger function and nobody may call it. When a transaction commits it refuses, for every role that writes, an entry from a gift that no release holds.

The migration drops `read_accounting_entries` in both schemas and creates it again with one more argument, `p_origin`, which has a default. Owner, mode and grantees stay as `al-3702-accounting-entries.md` lists them. It replaces these functions with the same owner, mode and grantees: `private.accounting_policy_content`, `private.accounting_gift_kind`, `private.accounting_gift_content`, `private.accounting_gift_admission`, `private.accounting_release_candidate`, `private.native_entry_content`, `private.native_entry_request`, `private.native_entry_check`, `private.post_native_entry`, `private.accounting_release_complete`, `tenant_guard.create_accounting_release`, `tenant_guard.read_accounting_release_review`, `tenant_guard.read_accounting_release` and `tenant_guard.read_accounting_entry`.
