## AL-1218 opening manifest without an earlier position

| Function                                                                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.review_field_account_opening(uuid, uuid, text, date)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_account_opening(uuid, uuid, text, bigint, text, date, text, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_account_openings(uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.review_field_account_opening(uuid, uuid, text, date)`                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_field_account_opening(uuid, uuid, text, bigint, text, date, text, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_account_openings(uuid)`                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.field_account_opening_package(uuid, uuid, text, date)`                                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_manifest_faults(uuid, uuid, text, uuid, text)`                              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_earlier_facts(uuid, uuid, text, date, text)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_statement()`                                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_manifest_whole()`                                                           | DEFINER  | `postgres` (owner)                      |
| `private.field_account_opening_position_belongs()`                                                         | INVOKER  | `postgres` (owner)                      |
| `authz.assignment_capabilities(uuid)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366974_al1218_opening_manifest.sql` adds two human commands for assignments with `field_accounts.prepare_opening`, which only Finance staff hold. Both ask for the live assignment and an explicitly granted legal entity. Saving also requires the version and the digest that were reviewed, and a replay checks current authority before it returns the earlier result.

Migration `20270357366975_al1218_opening_withdrawal.sql` replaces `tenant_guard.save_field_account_opening` with the same arguments, owner and grants. A withdrawal used to stop when its connection had not prepared an opening before.

Migration `20270357366976_al1218_opening_setup.sql` adds `read_field_account_openings` for the page that Finance prepares an opening on. For each granted legal entity it returns the time zone, today's date there, and for each currency the number of Field Accounts and the latest opening with its digest and who saved it. A colleague who is also a protected worker appears by public name. The migration also replaces `tenant_guard.save_field_account_opening` once more, with the same arguments, owner and grants, so that nobody can withdraw an opening after the Field Accounts have started. It gives `public.review_field_account_opening` and `public.save_field_account_opening` a `statement_timeout` of 60 seconds, because both go through every earlier gift. The limit of `authenticated` is 8 seconds, and PostgREST applies a function's own setting instead.

Migration `20270357366977_al1218_opening_worker_funds.sql` replaces `private.field_account_opening_package` with the same arguments, owner and grants. The stored text and the review no longer name the fund of a worker, not even by ID: what was left out for workers is one part for each reason. Each family carries one `factsSha256` over its fact IDs and amounts rather than one digest per fund, so neither `reviewedSha256` nor `manifest_sha256` (including the audit row) can confirm a guess about which gift went to which general fund or worker.

The guard gets no direct right on gifts, payments or reimbursements. `private.field_account_opening_package` reads them for it, refuses another entered organization, and answers with counts, amounts, digests and funds that belong to no worker, never with a donor or a payment. `private.field_account_opening_manifest_faults` is for the start (#1221) and only names what is wrong. No function starts an account, posts a gift or moves money.

`private.field_account_opening_manifest_whole` checks that a new manifest has a position for each account it lists. The check runs when the transaction commits. The caller is `authenticated` again by then and can't read `private`, so the check runs as its owner. It reads the positions of the row that was just written, by its organization and id, and its refusal names no row. A trigger runs it, and no role may call it.

Only a zero opening is available. An organization with earlier balances cannot use this path. The source package, private files, staged import and identity protections required by ADR-0106 must be in place before Finance can bring in those balances.

The setup reader checks the recorder’s linked logins through `private.person_logins`. A protected party in this tenant takes precedence over the staff profile name.

The digests touched by `review_field_account_opening`, `save_field_account_opening` and `read_field_account_openings` (`reviewedSha256`, `manifest_sha256`, `factsSha256` and `reimbursementsSha256`) cover the zero opening positions, one `factsSha256` per family over fact IDs and amounts (never per fund and never naming a worker’s fund ID, per `20270357366977`), aggregate counts and sums of left-out facts by reason and general fund, and carried-forward reimbursements. A manifest digest is computed only when no unresolved gift to a linked or worker fund exists before the first day. Only a holder of `field_accounts.prepare_opening` gets `reviewedSha256` or `manifest_sha256`, and receives the same accounts and left-out counts in plain form. Because `factsSha256` is computed once per family without fund IDs, neither `reviewedSha256` nor `manifest_sha256` (including the audit row) can tell which equal gift went to which general fund or worker.
