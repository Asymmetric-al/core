## AL-1141 what a used command ID tells people who work on expenses

| Function                                                                                                         | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `authz.caller_support_assignment_ids()`                                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.own_expense_is_readable(uuid, uuid, uuid, bigint)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.close_expense_draft(uuid, uuid, bigint, uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_expense_claim(uuid, uuid, text, text, uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.prepare_reimbursement_package(uuid, uuid, uuid[], uuid, uuid)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_reimbursement_payment(uuid, text, uuid, jsonb, bigint, date, text, uuid, uuid)`             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_reimbursement_package(uuid, uuid, text, text, date, text, uuid, uuid)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_expense_claim(uuid, uuid, bigint, uuid, date, text, text, text, bigint, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.submit_expense_claim(uuid, uuid, bigint, uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366853_al1141_own_expense_command_scope.sql` gives the answer of `al-1141-command-id-scope.md` to a person's own expenses: `save_expense_claim`, `submit_expense_claim` and `close_expense_draft`. These callers reach no Legal Entity by grant, so `private.own_expense_is_readable` decides it by what `read_own_expenses` requires: the person of the login, the Legal Entity and the Support Assignment of the version. It reads under the guard's own row security and writes nothing. The three commands ask it before they say that an ID was used or what a command did.

Migration `20270357366855_al1141_expense_staff_command_scope.sql` gives four staff commands for expenses the same answer by `private.field_command_reused`: `decide_expense_claim`, `prepare_reimbursement_package`, `release_reimbursement_package` and `record_reimbursement_payment`. Only what they say about an ID that was used changes. Their owners, grants, rights, locks and writes stay as they were. `save_expense_program` already answers this way.

Migration `20270357366856_al1141_people_receipts_in_the_command_log.sql` closes the same detail in the command log, which all signed-in staff of an organization read. `authz.caller_support_assignment_ids` returns the Support Assignments whose people the signed-in caller may see now, by the rule of `read_field_support_people`: the right `field_accounts.view_assignments` and the Legal Entity of the assignment. It takes no argument, finds the caller through `authz.request_assignment()`, and gives back IDs only. The restrictive policy `support assignment receipts by legal entity` on `public.crm_command_logs` calls it for the rows that name a Support Assignment. Every other row stays as visible as it was.
