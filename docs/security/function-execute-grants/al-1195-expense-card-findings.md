## AL-1195 what the organization's card paid of an expense

| Function                                                                                       | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.record_expense_card_payment(uuid, uuid, uuid, bigint, text, bigint, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.record_expense_card_payment(uuid, uuid, uuid, bigint, text, bigint, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.expense_claim_card_limit(uuid, uuid, text)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_expense_card_finding()`                                                         | INVOKER  | `postgres` (owner)                      |

Migration `20270357366857_al1195_expense_card_findings.sql` adds one guarded command, with its `public` wrapper, for the person an expense was sent to. It records how much of the sent version the organization's card paid, and decides about that version through `tenant_guard.decide_expense_claim`. So every check of a decision applies: `expenses.review`, the Legal Entity, the reviewer named when it was sent, and never the claimant, under any sign-in linked to them. An expense of another organization, one of a Legal Entity out of reach, one that does not exist and an ID that belongs to another expense get the same answer.

Each finding covers a further portion, of what that version still claims. An expense the card paid whole is declined. For a part, the claimant is asked to send only what they paid, or the expense is declined when they can't answer now. The finding stays with the expense. `tenant_guard.submit_expense_claim` refuses a later version that claims more than what is left, and the check of an approval refuses it too, whoever writes the row.

A finding is what the reviewer says they established. It is not evidence of the card's issuer. Nothing reads an amount or a payer out of the text of an older decision, and no other expense is compared by its merchant, amount or day.

`private.expense_card_findings` forces row security. The guard may `SELECT` and `INSERT` through `tenant_guard_isolation`; no request role reads or writes it, the service role included. A row belongs to the decision that tells who recorded it, when and with which command. Nothing in it is ever changed or removed, and triggers that stay on in replica mode refuse it for every role. The audit row carries IDs and the version, never an amount.

The migration replaces the bodies of `private.check_approved_expense_snapshot()`, `private.expense_decision(uuid, uuid, bigint)`, `tenant_guard.submit_expense_claim(uuid, uuid, bigint, uuid, uuid)`, `tenant_guard.read_own_expenses(uuid, uuid, boolean)` and `tenant_guard.read_submitted_expenses(uuid, uuid)`. Their owners and grants are unchanged. The claimant reads what the card paid of a version and how much is left. The reviewer of the newer version also reads the decision before it, with its reason. Nothing here pays anybody, calls a card's issuer or writes to the books.
