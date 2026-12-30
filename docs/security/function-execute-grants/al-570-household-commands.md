## AL-570 household commands

| Function                                                                                                  | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.record_party_kind(uuid, uuid, text, text, text, text)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.party_audit(uuid, uuid, text, text, uuid, jsonb, jsonb)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.lock_crm_parties(uuid, uuid[])`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.stored_organization_type(text)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.donor_organization_evidence(uuid, uuid)`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.party_problem(uuid, uuid, text)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.document_person(uuid, uuid, text, uuid, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.household_values(jsonb)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.membership_problem(uuid, uuid, uuid, timestamptz)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.insert_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz, uuid, text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.party_receipt_answer(uuid, text, jsonb, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_household(uuid, text, uuid, text, jsonb)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_crm_household(uuid, uuid, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_crm_household(uuid, uuid, jsonb)`                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.party_changes(jsonb, jsonb)`                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.update_crm_household(uuid, uuid, jsonb)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.update_crm_household(uuid, uuid, jsonb)`                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.end_crm_household_member(uuid, uuid, timestamptz)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.end_crm_household_member(uuid, uuid, timestamptz)`                                                | INVOKER  | `postgres` (owner), `authenticated`     |

`20270357472100_al570_household_commands.sql` records the kind of a new person and lets authorized staff create and edit households and their memberships.
The guard calls the existing recorder under row security. The creation core also accepts a documented import identity.
The lock, validation, receipt and audit functions run with the guard's privileges.
