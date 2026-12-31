## AL-1161 publication turned off for missionaries' support accounts

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.field_account_shown_profile(uuid, uuid)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_publication_proof(uuid, uuid)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_publication_faults(uuid, uuid, text)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.save_field_account_publication(uuid, uuid, bigint, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_own_support_accounts(uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.published_support_account(uuid, uuid, timestamp with time zone)`           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_support_notice_objection(uuid, uuid, uuid, uuid, text)`              | DEFINER  | `postgres` (owner)                      |

Migration `20270357366792_al1161_publication_off.sql` adds the first three functions and replaces the last four, whose arguments and grants stay the same. Staff with `field_accounts.manage_publication` can now also save that missionaries see nothing. That is the next version of the same choice, with the same fresh staff proof, reviewed version and audit record.

`private.field_account_shown_profile` says what the newest version shows. The link, the list and the content of a missionary's support accounts all ask it. While no view was chosen, or the newest one is off, an account is as absent as one without access. `private.field_account_publication_proof` gives a review, such as the one before Field Accounts start, the version in force, its view, since when, and one hash of them. `private.field_account_publication_faults` says whether that hash still holds, and first waits for a view that is being saved. All three read under the guard's own row security, return no name and write nothing. No command asks the last two yet.

`private.field_support_notice_objection` now holds a notice back for good once the account was hidden at any time since its event. Core still has no sender for these notices, so nobody but the owner may run it.

The down file puts the earlier texts back. It refuses once a view was turned off, because the earlier texts would show such an account again.
