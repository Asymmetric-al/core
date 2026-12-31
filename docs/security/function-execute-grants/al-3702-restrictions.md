## AL-3702 restrictions: what donors restricted, and its releases

| Function                                                                                                                     | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_entry_restrictions_complete()`                                                                           | DEFINER  | `postgres` (owner)                      |
| `private.accounting_restricted_balances(uuid, uuid, bigint, uuid[])`                                                         | INVOKER  | none (dropped)                          |
| `private.accounting_restriction_shortfalls(uuid, uuid, bigint, jsonb, boolean)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_earlier_expense(uuid, uuid)`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_line_restrictions(uuid, uuid, bigint, text, uuid)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_origin_of_correction(uuid, uuid, jsonb)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_release_entry(jsonb)`                                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_release_evidence(uuid, uuid, bigint, uuid[], uuid, jsonb, date)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_release_reviews(uuid, uuid, bigint)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_releases_due(uuid, uuid, bigint, date, uuid)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_restriction_balances(uuid, uuid, bigint, uuid, text, jsonb)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_restriction_ends(uuid, uuid, bigint)`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_restriction_is_known(uuid, uuid, bigint, uuid, text, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_restriction_problems(private.accounting_entries, jsonb, boolean)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.decide_accounting_donor_terms(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, uuid, text, date)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.post_restriction_release(uuid, uuid, jsonb, text, uuid, uuid)`                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_restriction_release(uuid, uuid, jsonb)`                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_accounting_restrictions(uuid, uuid, uuid, integer, integer)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_restriction_evidence(uuid, uuid, uuid, uuid, integer)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.review_restriction_evidence(uuid, uuid, text, uuid, text, uuid, integer, text, uuid, uuid)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.decide_accounting_donor_terms(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, uuid, text, date)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.post_restriction_release(uuid, uuid, jsonb, text, uuid, uuid)`                                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.preview_restriction_release(uuid, uuid, jsonb)`                                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_accounting_restrictions(uuid, uuid, uuid, integer, integer)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_restriction_evidence(uuid, uuid, uuid, uuid, integer)`                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_restriction_evidence(uuid, uuid, text, uuid, text, uuid, integer, text, uuid, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366795_al3702_restrictions.sql` adds five guarded human commands with their `public` wrappers. `read_accounting_restrictions` and `read_restriction_evidence` need `accounting.view`. The other three need `accounting.manage_setup`, the capability that posts an entry by hand. The two readers and `preview_restriction_release` write nothing. `post_restriction_release` writes one entry with its lines and one audit row, `review_restriction_evidence` one review and one audit row, or nothing. An organization that asks for two people cannot post a release: it is refused with `second_person_needed`, as an entry by hand is.

`decide_accounting_donor_terms` is dropped and made again, with the same owner, mode, capability and fresh staff proof, because it takes two more answers: how the restriction ends and its last day. Both have a default, so a caller that doesn't know them keeps working and leaves the end undecided.

`private.accounting_release_reviews` keeps why something that could be released is not. No request role reads it, the service role included; `tenant_guard` has `SELECT` and `INSERT` through its `tenant_guard_isolation` policy. Its rows never change and are never removed, for every role. A reason leaves the database only through the two readers; no audit row and no error holds it.

No answer holds a donor, a gift or the words donors were shown. A restriction is named by the key of its terms or by its line of the opening. For a Fund that is a missionary's now, the readers show no name of the Fund, and no reason written when something was set aside. The reason and the reference of an expense entry stay readable, as they are under Entries.

The twelve private invokers write nothing and read with the rights of the caller, so `tenant_guard` sees the entered organization only. `private.native_releases_due` is the one place that says which releases are due. `private.accounting_restriction_shortfalls` replaces `private.accounting_restricted_balances` so both refund review and commit check evaluate shortfalls per restriction key and sum negative balances per Fund.

`private.accounting_entry_restrictions_complete()` is a trigger function and nobody may call it. When a transaction commits it refuses, for every role that writes, an entry whose restricted lines name no known restriction, that takes a restriction below 0.00 on its own or a later date, or that releases more than is left of an expense or asset. A reduction from Giving may take a restriction below 0.00.

A refund, or the return of a refund that failed, moves the restriction that its gift was booked under. When the gift is part of the opening, nothing says which of the opening's restrictions holds it, so `private.accounting_refund_candidate` lets that refund wait with the reason `opening_restriction_unknown`.

The migration replaces these functions with the same owner, mode and grantees: `private.native_entry_role_problem`, `private.native_entry_content`, `private.native_entry_reversed_lines`, `private.native_entry_request_within`, `private.native_entry_shown`, `private.accounting_terms_line`, `private.accounting_refund_candidate`, `private.accounting_refund_release_complete`, `private.native_entry_check`, `private.post_native_entry`, `tenant_guard.preview_accounting_entry`, `tenant_guard.post_accounting_entry`, `tenant_guard.read_accounting_entries` and `tenant_guard.read_accounting_donor_terms`.
