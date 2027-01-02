## AL-1148 and AL-1149 the close of a support cycle

| Function                                                                                     | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.field_account_opening(uuid, uuid, text)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_positions(uuid, uuid, text)`                                  | INVOKER  | `postgres` (owner)                      |
| `private.field_account_cycle_family(text)`                                                   | INVOKER  | `postgres` (owner)                      |
| `private.field_account_cycle_end(date, text)`                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_cycle_cadence(uuid, timestamptz)`                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_account_digest(text)`                                                         | INVOKER  | `postgres` (owner)                      |
| `private.capture_field_account_ingestion(uuid, uuid, text)`                                  | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_sha256(uuid, uuid, text)`                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_history(uuid, uuid, text, timestamptz)`                       | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_faults(uuid, uuid, text, boolean)`                            | INVOKER  | `postgres` (owner)                      |
| `private.field_account_late_sources(uuid, uuid)`                                             | INVOKER  | `postgres` (owner)                      |
| `private.field_account_misplaced_gifts(uuid, uuid[], jsonb, date)`                           | INVOKER  | `postgres` (owner)                      |
| `private.field_account_uncounted_gifts(uuid, uuid, text, timestamptz, text)`                 | INVOKER  | `postgres` (owner)                      |
| `private.field_account_gift_gaps(uuid, uuid, text, timestamptz, text)`                       | INVOKER  | `postgres` (owner)                      |
| `private.field_account_settlement(uuid, uuid[], timestamptz)`                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_cycle_unlinked(uuid, uuid, text, date, date, text)`                   | INVOKER  | `postgres` (owner)                      |
| `private.field_account_occurrence_holds(uuid, uuid)`                                         | INVOKER  | `postgres` (owner)                      |
| `private.field_account_open_occurrences(uuid, uuid, text, bigint)`                           | INVOKER  | `postgres` (owner)                      |
| `private.field_account_unbalanced(uuid, uuid[])`                                             | INVOKER  | `postgres` (owner)                      |
| `private.field_account_close_faults(uuid, uuid, text, bigint, bigint)`                       | INVOKER  | `postgres` (owner)                      |
| `private.field_account_cycle_review(uuid, uuid, text)`                                       | INVOKER  | `postgres` (owner)                      |
| `private.field_account_close_sealed()`                                                       | DEFINER  | `postgres` (owner)                      |
| `private.field_account_close_proved()`                                                       | DEFINER  | `postgres` (owner)                      |
| `private.field_account_review_summary(jsonb)`                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_close_summary(private.field_account_closes)`                          | INVOKER  | `postgres` (owner)                      |
| `private.record_field_account_close(uuid, uuid, text, bigint, text, uuid, uuid, uuid, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.staff_field_account_cycles(uuid, uuid[], uuid, text, bigint)`                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.staff_field_account_statements(uuid, uuid, text, bigint, uuid)`                     | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_field_account_cycles(uuid, uuid, text, bigint)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_account_close(uuid, uuid, text, bigint, uuid)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.close_field_account_cycle(uuid, uuid, text, bigint, text, uuid, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.choose_field_account_cadence(uuid, text, bigint, uuid, uuid)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_account_cycles(uuid, uuid, text, bigint)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_account_close(uuid, uuid, text, bigint, uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.close_field_account_cycle(uuid, uuid, text, bigint, text, uuid, uuid)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.choose_field_account_cadence(uuid, text, bigint, uuid, uuid)`                        | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366928_al1148_support_cycle_close.sql` adds four guarded commands, each with its `public` wrapper. All four need `field_accounts.close_cycles`, a capability of finance staff only. They take the tenant, the caller's membership and its live Legal Entity grants before they look at a scope. A Legal Entity out of reach, one of another organization, a currency without a Field Account and one that does not exist get the same answer, `not_found`. How often cycles close belongs to the whole organization, so somebody who does not see every Legal Entity with a Field Account can't choose it and gets `not_found` too. `public.read_field_account_cycles` and `public.close_field_account_cycle` carry `SET statement_timeout TO '60s'`, because both prove a whole cycle and look for a gift that nothing counts among all there are, and an organization with many gifts can take longer than the 8 seconds that the `authenticated` role has.

The guard may call three private functions and nothing else of this change. `record_field_account_close` is the one way to write a close. It takes the lock of the Legal Entity, prepares the review again, and writes only when that is what the caller reviewed and nothing holds it. It writes all of a close or nothing, and it writes no occurrence, no entry, no gift and nothing in the books. The two `staff_` functions read. They answer with sums, one line for each Field Account and the day and IDs of gifts that hold a close, never with a gift's amount or its giver. Whoever closed a cycle shows by their public name when they are a protected worker. All three compare the entered tenant with their argument first and refuse with `42501`.

`field_account_close_sealed` and `field_account_close_proved` are triggers. They run with the owner's rights because a role that restores a database may insert and still must not get past them. The first refuses anything added to a close that stands. The second works the new close out again and checks the chain of all closes before it, or the new one does not stand. The other functions have no caller but these and their owner.

`field_account_opening` and `field_account_opening_positions` answer nothing until Operational Cutover (#1221) replaces them, and `capture_field_account_ingestion` is for that cutover alone. A missing answer blocks the first close and never counts as zero. So no cycle can close and none of this has an effect until an organization has started.

No role reads or writes the new tables, neither `service_role` nor `tenant_guard`, except that `tenant_guard` may read and append cadence choices of the entered organization. Triggers that stay on in replica mode refuse every change and removal of a row in the six tables for every role.

`authz.assignment_capabilities(uuid)` gains one line, put into the text that is installed. Its owner and its grants are unchanged. Audit rows carry IDs, the number, the last day, the currency and the digest, never an amount or a name.

No digest tells more about the worker a gift was toward than the plain answers do. `lines_sha256` covers account IDs and sums and nothing random, so it could be tried account by account after each gift. It is therefore answered only for a closed cycle, whose statement shows the same sums to the same people, holders of `field_accounts.close_cycles`. The open cycle answers `null` for it and for `items_sha256`, and doesn’t show either. `reviewed_sha256` covers the sums of each Field Account and the open reimbursements. It can’t be tried, because it also covers the digest of the items, which holds the random IDs of the occurrences, and no function answers those IDs. A cycle without an occurrence has no gift to ask about. The opening’s digest covers starting positions and no gift. `items_sha256` covers no Field Account, only the payment account and the component of each item. `content_sha256`, the digest in an audit row, covers a random `salt` in the kept text. No function and no audit row answers the salt. `support-cycle-digests.realstack.acceptance.test.ts` tries the amounts on each account and looks for the salt and the occurrence IDs in what `read_field_account_cycles`, `read_field_account_close` and `close_field_account_cycle` answer.

The close summary checks the closer’s linked logins through `private.person_logins`. If any linked party in this tenant requires protection, the summary uses a public alias or “Name withheld”.

Review checks placement both at the cycle boundary and now. It verifies the account of each entry against the Giving fact it covers, for the cycle and for everything before it, so that two errors cannot cancel each other inside the cycle or across its start or end. Closing repeats the comparison under the close lock. The gap search supplies pending account and control amounts for comparison only. A gift whose changes cannot be read holds the cycle as a gift error. Reads check the active assignment, capability and entity scope without holding the membership or grant rows. Closing and changing cadence still lock both. For more than 50 gifts awaiting live posting in this entity and currency (excluding unlinked gifts and missing currency accounts) the statements omit the live balance. The public statement read requests a two-second limit.
