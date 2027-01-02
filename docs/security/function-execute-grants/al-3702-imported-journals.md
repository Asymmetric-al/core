## AL-3702 Imported journals

| Function                                                                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.import_accounting_journals(uuid, uuid, jsonb, uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.import_accounting_journals(uuid, uuid, jsonb, uuid, uuid)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_entry_classes()`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_key(text)`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_matches(uuid, uuid, jsonb[], uuid, jsonb)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_lines(jsonb, boolean)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_digest(jsonb)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_plan(tenant_guard.command_context, uuid, jsonb, jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_evidence(private.accounting_entries)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_entry(private.accounting_entries, jsonb, tenant_guard.command_context, jsonb, uuid, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270358100900_al3702_imported_journals.sql` requires a person with
`accounting.manage_setup` for each action. Looking up or naming reimbursement
payments also requires `expenses.reimburse`. Only posting under the exclusive
books lock saves a mapping. The two new tables allow the guard to read and add
rows only in the entered organization. The writer is the write portion of
`private.post_native_entry`. Both callers use `private.native_entry_check` and
the same locks and audit. The checker, `private.native_entry_content`,
`private.native_expense_problems`, `private.native_entry_faults`, the original
posting function and the entry detail reader keep their owners, modes and grants.
