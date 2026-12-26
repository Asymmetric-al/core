## AL-2569 live matching

| Function                                                          | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.crm_folded_text(text)`                                   | INVOKER  | `postgres` (owner)                     |
| `private.crm_first_name_agrees(text, text, text, text)`           | INVOKER  | `postgres` (owner)                     |
| `private.crm_present_name(public.donors)`                         | INVOKER  | `postgres` (owner)                     |
| `private.crm_person_revision(public.donors)`                      | INVOKER  | `postgres` (owner)                     |
| `private.require_entered_crm(uuid)`                               | INVOKER  | `postgres` (owner)                     |
| `private.crm_surviving_donor(uuid, uuid)`                         | INVOKER  | `postgres` (owner)                     |
| `private.crm_people_by_email(uuid, text)`                         | INVOKER  | `postgres` (owner)                     |
| `private.find_crm_people(uuid, jsonb)`                            | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.crm_person_revisions(uuid, uuid[])`                      | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.crm_somebody_agrees_now(uuid, text, text, text, uuid[])` | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.check_crm_people(uuid, jsonb)`                           | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text)`  | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.crm_duplicate_donors(uuid, uuid, uuid[])`                | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.find_crm_people(uuid, uuid, jsonb)`                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.check_crm_people(uuid, uuid, jsonb)`                | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_crm_person_revisions(uuid, uuid[])`            | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb)`       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_crm_duplicate_donors(uuid, uuid, uuid[])`      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.find_crm_people(uuid, uuid, jsonb)`                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.check_crm_people(uuid, uuid, jsonb)`                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_crm_person_revisions(uuid, uuid[])`                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.file_crm_duplicates(uuid, uuid, uuid, jsonb)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.read_crm_duplicate_donors(uuid, uuid, uuid[])`            | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270357404000_al2569_live_matching.sql` adds the CRM's side of matching for a People import, and `20270357404001_al2569_import_questions.sql` the three entries that belong to one import. The entries are server-only. Each public wrapper takes the organization from a stored row and only compares it with the expected one. The entries of a check or an import read the import again inside the organization. `file_crm_duplicates` also requires the profile that acts for that import. The `private` definers read `public.donors` and refuse a transaction that did not enter the organization, so the guard receives no table privilege. Their answers name records of the CRM, so only the server may read them before the owner of the records says what a person may see.
