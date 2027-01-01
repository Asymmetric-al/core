## AL-1806 receiving mail through an organization's own signed address

| Function                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.arrived_mail_keys(uuid, text, uuid[])`                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.end_receiving_overlap(uuid, uuid)`                                    | INVOKER  | `postgres` (owner)                      |
| `private.forget_mail_origin()`                                                 | DEFINER  | `postgres` (owner)                      |
| `private.lock_mail_waiting_change()`                                           | INVOKER  | `postgres` (owner)                      |
| `private.mail_delivery_evidence(uuid, uuid)`                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_domain_comes_in(uuid, text)`                                     | INVOKER  | `postgres` (owner)                      |
| `private.mail_domain_moved(uuid, text)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.mail_names_other_organization(uuid, integer, text[])`                 | INVOKER  | `postgres` (owner)                      |
| `private.mail_receiving_evidence(uuid, uuid)`                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_return_address_proved(uuid, text)`                               | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.usable_receiving_secrets(uuid, text)`                                 | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.admin_unread_mail_reasons(uuid, uuid[])`                               | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.mail_inbound_store(jsonb)`                                             | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_apply_event(uuid, uuid, text, jsonb)`                   | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_door(uuid, text)`                                       | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_due(text, integer)`                                     | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_key_refused(uuid, uuid, text, text, timestamptz)`       | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_note_lookup(uuid, integer, timestamptz, text, boolean)` | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_read_key(uuid, uuid, text)`                             | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)`                 | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_refused(uuid, text)`                                    | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_store(uuid, uuid, text, jsonb)`                         | DEFINER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.admin_unread_mail_reasons(uuid, uuid[])`                         | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.mail_receiving_read_key(uuid, uuid, text)`                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)`           | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)`                   | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270357366824_al1806_receiving_mail.sql` adds them, except `public.mail_inbound_store(jsonb)`, `private.mail_return_address_proved(uuid, text)` and `tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)`: it replaces their bodies, and their grants stay the same.

`public.mail_receiving_door` answers a signed address before anybody can check a signature, so it names one organization and its sealed signing secrets, and says the same for an unknown address and for one that takes nothing. `public.mail_receiving_store` and `public.mail_receiving_apply_event` act only for the organization whose secret the caller names, and only while that secret counts. What a message says about its recipients can put it on hold there, and never gives it to another organization. `private.mail_names_other_organization` decides that. It reads the claims of every organization, so only the owner may call it. They are DEFINER functions because a message or a sent mail may already belong to another organization, which the guard cannot see. `public.mail_receiving_due`, `public.mail_receiving_note_lookup` and `public.mail_receiving_key_refused` serve the regular job of the server, across organizations. `public.mail_receiving_read_key` and `public.mail_receiving_record_origin` take the organization from the stored message and enter it. `public.admin_unread_mail_reasons` runs as the signed-in person. The command behind it asks for the right to see the dashboard, reads only messages of that organization, and answers with three known codes, never with other text of an error.

The trigger `private.lock_mail_waiting_change` takes a shared transaction lock for the organization when a message enters or leaves the waiting count. Disconnect, Stop and Remove hold that lock exclusively while checking the count and changing the connection. The trigger reads only the affected row.
