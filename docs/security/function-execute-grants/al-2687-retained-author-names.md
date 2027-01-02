## AL-2687 (WP14): retained names of erased workers, on what they wrote or started

| Function                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------- | -------- | ---------------------------------- |
| `private.person_parties(uuid,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.withheld_login(uuid,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366957_al2687_retained_author_names.sql` adds both functions. `private.withheld_login` says whether an organization withholds the name of a login, and the public alias to show instead. `private.person_parties` gives the records merged with a record. Both run with the rights of their caller: for `tenant_guard`, row security limits what they read to the organization of the command. No request or service role can run them.

The migration also changes the text of eleven functions. Their signatures, owners, security modes and grants stay as they were:

- `private.crm_note_author_names(uuid,uuid[])`
- `tenant_guard.import_person_name(uuid,uuid)`
- `tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)`
- `private.support_person_name(uuid,uuid)`
- `private.support_reply_author(uuid,uuid)`
- `authz.post_comment_author_names(uuid)`
- `tenant_guard.read_expense_program(uuid,uuid)`
- `tenant_guard.read_submitted_expenses(uuid,uuid)` and `tenant_guard.read_reimbursements(uuid,text,uuid,uuid)`
- `private.withheld_member_names(uuid)` and `private.accounting_staff_name(uuid,uuid)`, which now follow merged records
