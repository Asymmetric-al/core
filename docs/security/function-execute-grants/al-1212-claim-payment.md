## AL-1212 and AL-1214 the payment of an approved claim: what is handed over, and what finance records about it

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_reimbursements(uuid, text, uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_reimbursement_packages(uuid, uuid, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.prepare_reimbursement_package(uuid, uuid, uuid[], uuid, uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_reimbursement_package(uuid, uuid, text, text, date, text, uuid, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_reimbursement_payment(uuid, text, uuid, jsonb, bigint, date, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_reimbursements(uuid, text, uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_reimbursement_packages(uuid, uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.prepare_reimbursement_package(uuid, uuid, uuid[], uuid, uuid)`                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.release_reimbursement_package(uuid, uuid, text, text, date, text, uuid, uuid)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_reimbursement_payment(uuid, text, uuid, jsonb, bigint, date, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.reimbursement_package_content(uuid, uuid, text, uuid[])`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.reimbursement_standing(uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_reimbursement_package()`                                                              | INVOKER  | `postgres` (owner)                      |
| `private.check_reimbursement_handoff()`                                                              | INVOKER  | `postgres` (owner)                      |
| `private.check_reimbursement_payment()`                                                              | INVOKER  | `postgres` (owner)                      |

Migration `20270357366854_al1212_claim_payment.sql` adds five guarded commands, each with its `public` wrapper. All five need `expenses.reimburse`, a capability of its own: who may approve an expense does not get it from that. The two readers write nothing. The three that write take the tenant, the caller's membership and then one lock for the Legal Entity, recheck the right, and write once for each command ID.

They work only within the Legal Entities the caller may see. An amount, a package or a payment of another organization, one of a Legal Entity out of reach and one that does not exist get the same answer. Nobody hands over or records a payment for their own expense. People are compared, not sign-ins: every sign-in that `private.person_logins` connects counts as the same person, a separate donor login included.

With `p_with_amount_id`, `read_reimbursements` gives the other amounts that one payment with this one can have covered: only those of the same person, Legal Entity and currency, and at most 99. A name it shows is the alias when the person's name is withheld, also for whoever prepared a package.

An amount owed is handed over once: the key of `private.reimbursement_handoff_coverage` is the amount. Another package with the same amount is then listed no more, and `read_reimbursement_packages` answers `stale` for it instead of its content, so no file of it is given out. The package that was handed over can still be read. A payment covers what is owed once: a check at the end of the statement refuses a row that covers more than was approved. What was paid beyond that is stored as overpaid, and only when the caller names exactly that much. A payment above the largest amount one record or one expense can hold is refused (`too_large`). Money that came back is recorded once for each reference of the same payment, until somebody corrects that record. Nothing in the six tables is ever changed or removed, and triggers that stay on in replica mode refuse it for every role. No request role reads or writes them, the service role included.

Audit rows carry IDs only, never a name, an amount, a reference or whom a package was handed to. A download of a package leaves a row through `tenant_guard.record_export_audit`, whose body gains one action; its owner and grants are unchanged. The same is true of `authz.assignment_capabilities(uuid)`, which gains one line, and of `private.expense_decision(uuid, uuid, bigint)`, which now also says how far a payment has come. `private.reimbursement_standing(uuid)` has no `SET` clause, as `private.new_gift_target` has none: the planner can then put it into the calling query and read one amount by index. Every name in it has its schema, and every caller sets an empty search path.

Nothing here pays anybody, calls a provider, changes a support balance or writes to the books.
