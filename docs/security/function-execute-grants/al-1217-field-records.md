## AL-1217 how long Field Accounts records are kept, what holds them and what a copy may hold

| Function                                                                                              | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.lock_field_records(tenant_guard.command_context, uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.place_field_records_hold(uuid, uuid, text, uuid, text, text, date, uuid, uuid)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_record_list(uuid, uuid, text, text, text)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_records(uuid)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_field_record_results(uuid, uuid, text, text, uuid, uuid)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_field_records_hold(uuid, uuid, uuid, text, uuid, uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_records_period(uuid, uuid, text, bigint, bigint, integer, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.place_field_records_hold(uuid, uuid, text, uuid, text, text, date, uuid, uuid)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_record_list(uuid, uuid, text, text, text)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_records(uuid)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_field_record_results(uuid, uuid, text, text, uuid, uuid)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.release_field_records_hold(uuid, uuid, uuid, text, uuid, uuid)`                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_field_records_period(uuid, uuid, text, bigint, bigint, integer, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.field_account_records_faults(uuid, uuid, text[], text)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_records_rules(uuid, uuid, text[])`                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_record_answers(uuid, uuid, text, timestamp with time zone)`                            | INVOKER  | `postgres` (owner)                      |
| `private.field_records(uuid, uuid, text)`                                                             | INVOKER  | `postgres` (owner)                      |
| `private.field_records_choice(uuid, uuid, text, text, integer[], timestamp with time zone)`           | INVOKER  | `postgres` (owner)                      |
| `private.field_records_in_force(uuid, uuid, timestamp with time zone)`                                | INVOKER  | `postgres` (owner)                      |
| `private.field_records_obligation_subjects(uuid)`                                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_expense_claim(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_expense_program(uuid, uuid)`                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_gift_retry(uuid, uuid)`                                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_opening_manifest(uuid, uuid)`                                               | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_opening_shadow(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_opening_shadow_work(uuid, uuid)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_records_decision(uuid, uuid)`                                               | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_records_hold(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_reimbursement_package(uuid, uuid)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_reimbursement_payment(uuid, uuid)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_access(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_assignment(uuid, uuid)`                                             | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_cadence(uuid, uuid)`                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_cycle(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_notice_choice(uuid, uuid)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_participant(uuid, uuid)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_publication(uuid, uuid)`                                            | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_rule(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_support_source(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_records_period_end(timestamp with time zone, text, integer)`                           | INVOKER  | `postgres` (owner)                      |
| `private.field_records_review(uuid, uuid, text, timestamp with time zone, boolean, boolean)`          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_records_staff_name(uuid, uuid)`                                                        | INVOKER  | `postgres` (owner)                      |
| `private.field_records_withheld(text, text)`                                                          | INVOKER  | `postgres` (owner)                      |
| `private.staff_field_record_list(uuid, uuid, text, text, text, timestamp with time zone)`             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.staff_field_records(uuid, uuid[], text[], timestamp with time zone)`                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.staff_field_records_kind(uuid, uuid, text, timestamp with time zone)`                        | INVOKER  | `postgres` (owner)                      |
| `authz.assignment_capabilities(uuid)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366973_al1217_field_records.sql` adds two readers and four commands, each with its `public` wrapper. All six need `field_accounts.manage_records`, which `authz.assignment_capabilities(uuid)` now gives to finance staff and to tenant administrators; its owner and grants are unchanged. The four that write take the organization, the caller's membership, its grants and then one lock for the Legal Entity through `tenant_guard.lock_field_records`, recheck the right, ask for a fresh staff proof, and write once for each command ID.

`public.read_field_records`, `public.read_field_record_list`, `public.save_field_records_period` and `public.record_field_record_results` carry `SET statement_timeout TO '60s'`, because each goes through every record of a kind, and an organization with many closed cycles can take longer than the 8 seconds that the `authenticated` role has.

They work only within the Legal Entities the caller may see. A Legal Entity out of reach, one of another organization and one that does not exist get the same answer. Each kind of record also has the capability that shows it elsewhere, in `private.field_records_purposes`. Without that one, `read_field_records` says only that the kind exists, with no count, and the list, the period and the results answer as if the kind were not there.

The five helpers that `tenant_guard` may execute refuse any organization but the one of the command, and write nothing. Three of them read tables that `tenant_guard` cannot read itself, and give counts, keys, dates, versions, the labels of support assignments and the names of staff who placed a hold or chose a period. A record about a protected person, or about somebody whose level of protection nobody has reviewed, gives no label. The list reads the level that staff set for the person and decides none.

The other two, `private.field_account_records_rules` and `private.field_account_records_faults`, have no caller yet. They are for the readiness review of a start (AL-1220) and for the start itself (AL-1221). They read kinds, schedules and choices, no record and no person. They can only object: an empty list means that nothing stands against the rules, never that anything may start.

`private.field_records` runs the function that is named after the kind, `private.field_records_of_<purpose>`. It does so only for a purpose that is in `private.field_records_purposes`, which only a migration can write, and it quotes the name.

No request role reads or writes the seven tables, the service role included. `tenant_guard` reads the kinds and the schedules and adds to the other five. Nothing in the six tables of facts is ever changed or removed, and triggers that stay on in replica mode refuse it for every role. Only a later migration adds a schedule. This one adds none.

Migration `20270357366979_al1217_opening_records.sql` adds four kinds of record, with a function for each: the openings (AL-1218), their comparisons with Giving and the work on one (AL-1219), and the choices of who gets updates (AL-1139). It adds no schedule, right or grant. The four functions read tables that no request role reads. An amount that a comparison leaves out names a fund, so the comparison is also withheld for the worker of that fund.

Audit rows carry IDs, versions, dates and counts, never a name and never the reference of a hold. `private.field_records_period_end`, `private.field_records_withheld`, `private.field_records_choice` and `private.field_records_obligation_subjects` have no `SET` clause, as `private.reimbursement_standing` has none, so the planner can put them into the calling query. Every name in them has its schema, and every caller sets an empty search path.

Nothing here removes, exports or moves a record, posts, pays or closes anything, and nothing that does asks it.

Hold history checks staff names across linked logins. Support access and notice choices include every linked party in this tenant when checking whether to withhold a record. Both readers resolve logins once per membership in the requested legal entity.

The digests touched by `read_field_records`, `save_field_records_period` and `record_field_record_results` (`sha256`, `reviewed_sha256`, `content_sha256`, `keys_sha256` and `rulesSha256`) cover only retention schedules, cohort counts and record keys of due Field Account records for the selected legal entity. They cover no gift, donor or worker-to-gift pairing, and only a holder of `field_accounts.manage_records` receives `sha256` alongside the same due-record counts in plain form.
