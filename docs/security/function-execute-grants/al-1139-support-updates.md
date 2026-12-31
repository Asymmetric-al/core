## AL-1139 who can still open a support assignment, and who gets updates about it

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.field_support_reader_proof(uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_support_reader_faults(uuid, uuid, text, text)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_support_notice_offered_since(text, text)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_support_notice_objection(uuid, uuid, uuid, uuid, text)`                                              | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.read_field_support_updates(uuid, uuid)`                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_support_updates(uuid, uuid, uuid, bigint, boolean, boolean, boolean, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_support_updates(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_field_support_updates(uuid, uuid, uuid, bigint, boolean, boolean, boolean, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366790_al1139_reader_proof.sql` adds two reads for a review, such as the one before Field Accounts start. `private.field_support_reader_proof` counts the support assignments of a legal entity and currency, who takes part in them and who has access, and gives one hash of those records. `private.field_support_reader_faults` says whether that hash still holds. Both read under the guard's own row security, return no name and no ID, and write nothing. No command asks them yet.

Migration `20270357366791_al1139_support_updates.sql` adds who gets updates about a support assignment. Reading needs `field_accounts.view_assignments` and saving needs `field_accounts.manage_people`, the rights that People and access needs today, and both stay inside the caller's legal entities. A choice can only be saved for a sign-in with access, and it gives no access.

`private.field_support_notice_objection` says why a waiting notice must not go out. It is a definer because it reads the ledger and the publication, which no sender should read itself. Core has no sender for these updates, so nobody but the owner may run it. The slice that adds a sender grants it to that sender alone. `private.field_support_notice_offered_since` answers never for every update until the owner of the message keys replaces it.
