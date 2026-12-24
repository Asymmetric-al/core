## AL-3702 what each expense was for, and where

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `private.native_expense_problems(text, text, text)`         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_shared_cost_left(uuid, uuid, bigint, date)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357352695_al3702_expense_function.sql` adds no command. `private.native_expense_problems` reads no organization's rows; the check on `private.accounting_entry_lines` calls it for every role that writes. `private.native_shared_cost_left` reads the entry lines of the organization, legal entity and month it is given.

The migration replaces these functions with the same owner, mode and grantees: `private.native_entry_content`, `private.native_entry_reversed_lines`, `private.native_entry_request`, `private.native_entry_check`, `private.post_native_entry`, `private.native_entry_shown`, `tenant_guard.read_accounting_entries` and `tenant_guard.read_accounting_periods`.
