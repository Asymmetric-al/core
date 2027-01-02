## AL-2687 (WP14): names in Accounting

| Function                                   | Security | EXECUTE grantees (exact)           |
| ------------------------------------------ | -------- | ---------------------------------- |
| `private.accounting_staff_name(uuid,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366942_al2687_accounting_names.sql` adds this helper. Accounting's readers run as `tenant_guard` and ask it for the name of the person who posted, decided, closed or imported something. It shows a protected worker by public alias, or as "Name withheld". No request role can run it.

The migration also replaces the 23 functions that name such a person, in 28 places, and changes nothing else in them. `private.native_book_check_shown(text,integer)` and the readers `read_accounting_book_check` (AL-3702), `read_accounting_book_changes` (AL-1051) and `read_bank_evidence_changes` (AL-3702, year-end close) are among them, and so is `private.accounting_placed_gifts(uuid,uuid,date,uuid,boolean,integer)` (AL-3702), which names who took a payment in, changed its split or decided about it. `private.field_account_close_summary(private.field_account_closes)` (AL-1148) already hides a protected worker who closed a support cycle with its own lookup, and stays as it is because Field Accounts never ask Accounting. The expense readers (`read_expense_program`, `read_submitted_expenses`, `read_reimbursements`) already apply the same rule and stay as they are. The signatures, owners, security modes and grants of all of these stay as recorded by the work packages that created them.
