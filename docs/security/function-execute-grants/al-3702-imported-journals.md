## AL-3702 Imported journals

| Function                                                                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.import_accounting_journals(uuid, uuid, jsonb, uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.import_accounting_journals(uuid, uuid, jsonb, uuid, uuid)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_bill_lines(jsonb)`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_entry_classes()`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_hand_check(uuid, uuid, text, tenant_guard.command_context, jsonb)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_hand_request(jsonb)`                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_key(text)`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_matches(uuid, uuid, jsonb[], uuid, jsonb)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_lines(jsonb, boolean)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_digest(jsonb)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_plan(tenant_guard.command_context, uuid, jsonb, jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_journal_evidence(private.accounting_entries)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_entry(private.accounting_entries, jsonb, tenant_guard.command_context, jsonb, uuid, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357367002_al3702_imported_journals.sql` requires a person with
`accounting.manage_setup` for each action. Looking up or naming reimbursement
payments also requires `expenses.reimburse`. Only posting under the exclusive
books lock saves a mapping. The two new tables allow the guard to read and add
rows only in the entered organization. The writer is the write portion of
`private.post_native_entry`. Both callers use `private.native_entry_check` and
the same locks and audit. The checker, `private.native_entry_content`,
`private.native_expense_problems`, `private.native_entry_faults`, the original
posting function and the entry detail reader keep their owners, modes and grants.

For an entry by hand, the request and audit keep the IDs the person reviewed.
The guard can read `private.accounting_entries.hand_separate_from`, which holds
the original entries behind those IDs. This keeps the decision in force across
later adjustments without granting the guard access to the audit log.
The check compares the date and the amounts by account and Fund within the
same books. If those totals all vanish, the check compares the move by
function, region, donor restriction, restriction key and support assignment.
Two different references distinguish hand entries.
An import checks matching amounts even when the references differ. A new match
expires the earlier approval.
