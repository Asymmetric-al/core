## AL-620 shared mailbox review

| Function                                                                        | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.crm_person_values(jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_typed_email(jsonb)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_people_at_email(uuid, text)`                                       | INVOKER  | `postgres` (owner)                      |
| `private.crm_surviving_people(uuid, uuid[])`                                    | INVOKER  | `postgres` (owner)                      |
| `private.crm_address_now(uuid, text, text, text, uuid[])`                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_separation_digest(uuid[])`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_crm_person_receipt()`                                            | INVOKER  | `postgres` (owner)                      |
| `private.find_crm_people(uuid, jsonb)`                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.check_crm_people(uuid, jsonb)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text)`                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.person_values(jsonb)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.person_receipt_answer(uuid, text, jsonb)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_crm_person(uuid, uuid, jsonb)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])` | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366594_al620_shared_mailbox.sql` adds mailbox evidence and keeps one holder. The CRM definers require the entered organization. The address check returns only a verdict. The separation digest proves a reviewed set on replay without retaining a second copy of the identifiers. Erasure clears that proof. The value and digest helpers read no records. Migration `20270357366595_al620_imported_person.sql` makes the import command check the decision against the confirmed row. The staff and service entry points retain their existing grants.
