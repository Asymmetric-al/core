## AL-620: a person who shares a mailbox

| Function                                                  | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------- | -------- | ---------------------------------- |
| `private.crm_person_values(jsonb)`                        | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.crm_typed_email(jsonb)`                          | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.crm_people_at_email(uuid, text)`                 | INVOKER  | `postgres` (owner)                 |
| `private.crm_surviving_people(uuid, uuid[])`              | INVOKER  | `postgres` (owner)                 |
| `private.crm_address_now(uuid, text, text, text, uuid[])` | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20270357408000_al620_shared_mailbox.sql` lets an import add a person beside the one who has their e-mail address. `crm_address_now` answers with one word about an address, never with a person, and refuses a transaction that did not enter the organization. `crm_people_at_email` and `crm_surviving_people` read the CRM only inside such definers. `crm_person_values` and `crm_typed_email` read nothing.
