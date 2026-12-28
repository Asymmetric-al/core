## AL-570 organization commands

| Function                                                                                 | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.organization_patch(jsonb)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.organization_values(jsonb)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.organization_donor_type(text)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.insert_crm_organization_donor(uuid, uuid, text, text, text, jsonb, text, text)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_organization(uuid, text, uuid, text, jsonb)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_crm_organization(uuid, uuid, jsonb)`                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_crm_organization(uuid, uuid, jsonb)`                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.update_crm_organization(uuid, uuid, jsonb)`                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.update_crm_organization(uuid, uuid, jsonb)`                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.add_crm_organization_contact(uuid, uuid, uuid, timestamptz)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.add_crm_organization_contact(uuid, uuid, uuid, timestamptz)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.end_crm_organization_contact(uuid, uuid, timestamptz)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.end_crm_organization_contact(uuid, uuid, timestamptz)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_crm_party_kind(uuid, uuid[], text, text)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_crm_party_kind(uuid, uuid[], text, text)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |

`20270357472110_al570_organization_commands.sql` lets authorized staff create and edit organizations and contacts and document unknown party kinds.
Only the donor insert runs with owner rights. It checks the entered tenant and inserts the new organization's contact data without granting the guard access to the donor email column.
