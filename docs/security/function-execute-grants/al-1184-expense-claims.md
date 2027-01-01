## AL-1184 a missionary's own expense, saved and sent

| Function                                                                                                         | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_own_expenses(uuid, uuid, boolean)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_expense_claim(uuid, uuid, bigint, uuid, date, text, text, text, bigint, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.submit_expense_claim(uuid, uuid, bigint, uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.close_expense_draft(uuid, uuid, bigint, uuid, uuid)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_submitted_expenses(uuid, uuid)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_own_expenses(uuid, uuid, boolean)`                                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_expense_claim(uuid, uuid, bigint, uuid, date, text, text, text, bigint, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.submit_expense_claim(uuid, uuid, bigint, uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.close_expense_draft(uuid, uuid, bigint, uuid, uuid)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_submitted_expenses(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.expense_claimant_assignments(uuid, uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_claim_end(uuid, uuid)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_decision(uuid, uuid, bigint)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_expense_claim_items()`                                                                            | INVOKER  | `postgres` (owner)                      |
| `private.expense_reviewer_problem(uuid, uuid, uuid)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_expense_program(uuid, uuid)`                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_expense_program(uuid, uuid, bigint, text, date, uuid, text, text, uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `authz.assignment_capabilities(uuid)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366850_al1184_expense_claims.sql` adds four guarded commands for a missionary's own expenses and one read for finance staff, with their `public` wrappers. The first four need `expenses.submit_own`, the last needs `expenses.review`. All lock the tenant and the caller's membership and recheck the right first.

A missionary reaches an expense only while three facts hold: it belongs to the person behind the sign-in, that person takes part in its Support Assignment, and the membership has a live grant for it. Another person's expense, one of another organization and one that does not exist get the same answer. An organization that never turned expenses on gives the answer of a page that does not exist.

The original claim reader and the AL-1185 inverse use the same access checks. When a correction moves an expense, the claimant needs current access to the assignment of each submission to read its details. Rolling back the comparison fields keeps that restriction in force.

Saving appends a version; nothing is ever changed or removed, and triggers that stay on in replica mode refuse it for every role. Sending records one version once, with the program version that counted on the day of the expense and the one that names the reviewer on the day it is sent. It refuses while nobody else can review it. The reviewer can't be the person who claims: people are compared, not sign-ins. Sending first locks the sender's and the reviewer's membership together, in ID order, as `tenant_guard.revoke_membership` does, so an expense can't cancel the end of somebody's access. If the setup names another reviewer meanwhile, sending takes that membership only when nobody holds it.

`read_submitted_expenses` writes nothing and answers only for the Legal Entities the caller's assignment holds. It names the person who sent an expense; a protected worker shows by public name only. The audit rows carry IDs and numbers, never a merchant, a purpose or an amount.

No request role reads or writes the five tables, the service role included. The migration also replaces `authz.assignment_capabilities(uuid)` by its own text plus one line, `expenses.submit_own` in `missionary_support`; it stops if that text is not as expected, and its marks, owner and grants are unchanged. Nothing here approves an expense, records a debt or moves money; `al-1192-expense-decisions.md` adds the decision and replaces the bodies of `private.expense_claim_end` and `private.expense_decision`.

The migration updates three Expense Program functions. `private.expense_reviewer_problem` looks up the reviewer's logins once per check, regardless of how many missionaries participate. `tenant_guard.read_expense_program` looks them up once per staff name. `tenant_guard.save_expense_program` locks the caller's and the reviewer's membership together, in the same order as sending. The owners and grants stay the same. The rollback restores the earlier definitions.

Undo every later migration, newest first, before rolling back donor moves (`20270357366801`). That rollback drops `private.person_logins` and refuses while expense claims or Support address setup still need it.
