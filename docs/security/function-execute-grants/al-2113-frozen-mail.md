## AL-2113 frozen mail: a finished message, stored sealed and sent in counted calls

| Function                                                                       | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `private.expire_frozen_mail(timestamptz)`                                      | INVOKER  | `postgres` (owner)                     |
| `private.frozen_mail_state(uuid, text, uuid, uuid)`                            | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.mail_open_frozen(uuid, jsonb, jsonb)`                                 | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.mail_restriction(uuid, text, boolean, uuid)`                          | DEFINER  | `tenant_guard`, `postgres` (owner)     |
| `private.mail_sender_refs(uuid)`                                               | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.purge_frozen_mail()`                                                  | DEFINER  | `postgres` (owner)                     |
| `public.mail_frozen_claim(uuid, uuid, text, text[], text)`                     | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)`       | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)`               | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)` | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357424010_al2113_frozen_mail.sql` adds them. It also replaces the bodies of `private.record_mail_communication()` and `public.mail_delivery_sweep(integer, text, text)`; their signatures, marks, owners and grants stay the same. Only the claim answers a stored message, and only to the worker it gave the call to. No signed-in person can reach any of them.
