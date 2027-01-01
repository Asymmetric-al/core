## AL-1192 the decision about an expense, and what is owed for it

| Function                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.decide_expense_claim(uuid, uuid, text, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.decide_expense_claim(uuid, uuid, text, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.expense_claim_end(uuid, uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_decision(uuid, uuid, bigint)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.expense_claimant_can_answer(uuid, uuid, bigint)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_approved_expense_snapshot()`                             | INVOKER  | `postgres` (owner)                      |

Migration `20270357366851_al1192_expense_decisions.sql` adds one guarded command, with its `public` wrapper, for the person an expense was sent to. It locks the tenant and the caller's membership, rechecks `expenses.review` and then takes the lock of that expense, the one its claimant's commands take.

It decides only about the newest version, once. The caller must be the reviewer named when the expense was sent, must still be able to review for its Legal Entity, must not take part in its work, and must not be the person who claims it. People are compared, not sign-ins: every sign-in that `private.person_logins` connects counts as the same person, a separate donor login included. A sign-in that is linked to no person can't be recognized as the claimant's. An expense of another organization, one of a Legal Entity out of reach and one that does not exist get the same answer.

Every decision but an approval needs a reason of up to 500 characters, which the claimant reads. Information is asked for only while the claimant can answer: they take part and have access, and expenses are on today and on the day of the expense. An approval also records once what was approved and once what is owed. A check refuses an approval that differs from the approved items of its version, and a foreign key refuses an amount owed that differs from the approval. Nothing is ever changed or removed, and triggers that stay on in replica mode refuse it for every role.

The audit row carries IDs, the version and the decision, never the reason, a merchant, a purpose or an amount. No request role reads or writes the three tables, the service role included. The migration replaces the bodies of `private.expense_claim_end` and `private.expense_decision`; their owner and grants are unchanged. Nothing here pays anybody, changes a support balance or writes to the books.
