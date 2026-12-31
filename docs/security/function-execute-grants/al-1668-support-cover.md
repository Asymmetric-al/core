## AL-1668 who covers a Support inbox, and assigning a conversation

| Function                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.hold_support_people(uuid, uuid, uuid[])`                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_cover(uuid, boolean)`                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_person_name(uuid, uuid)`                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_staff(uuid, uuid)`                                            | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `public.assign_support_conversation(uuid, uuid, text, text, text, text)`       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_cover(uuid)`                                              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.set_support_agent(uuid, uuid, uuid, boolean)`                          | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[])`             | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.assign_support_conversation(uuid, uuid, text, text, text, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_cover(uuid)`                                        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.set_support_agent(uuid, uuid, uuid, boolean)`                    | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[])`       | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357366795_al1668_support_cover.sql` adds them. All four commands check that the caller is live staff of the organization entered. Only a tenant administrator may make somebody a Support agent or say who covers an inbox, and only they get the names and sign-in addresses of the staff to choose from; the address of a protected field worker is left out. Covering an inbox gives no access. Being a Support agent does: they may answer people and hand a conversation to Member Care.
