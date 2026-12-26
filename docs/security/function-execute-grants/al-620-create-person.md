## AL-620: the command that creates a person

| Function                                                                        | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.create_crm_person(uuid, uuid, jsonb)`                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_crm_person(uuid, uuid, jsonb)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])`       | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.person_receipt_answer(uuid, text, jsonb)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.person_values(jsonb)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_name_text(text)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_phone_text(text)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_email_key(text)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_person_state(uuid, uuid)`                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.insert_crm_donor(uuid, uuid, text, text, text, jsonb)`                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.guard_crm_person_receipt()`                                            | INVOKER  | `postgres` (owner)                      |

Two migrations add one command with two entries: `20270357365575_al620_create_person.sql` the command and the staff entry, `20270357365576_al620_create_imported_person.sql` the entry of a People import. `create_crm_person` opens with `tenant_guard.begin_human_command` for `admin.crm.manage`. `create_imported_person` is a worker entry: its wrapper reads the organization from the import's stored dispatch request, and the caller's organization is only an expectation. `insert_crm_donor` writes the donor row for the entered organization only, because the guard holds no e-mail column of `donors`. `guard_crm_person_receipt` is a trigger function and needs no grant.
