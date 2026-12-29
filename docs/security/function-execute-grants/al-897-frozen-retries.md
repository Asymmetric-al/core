## AL-897 frozen mail delivery

| Function                                                                                      | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.expire_frozen_mail(timestamp with time zone)`                                        | INVOKER  | `postgres` (owner)                     |
| `private.frozen_mail_state(uuid, text, uuid, uuid)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.frozen_mail_expiry(private.mail_frozen_messages)`                                    | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `public.mail_frozen_due(integer, text, text, text, text[])`                                   | DEFINER  | `service_role`, `postgres` (owner)     |
| `public.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)`       | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)` | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)`                              | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)`                | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357366652_al897_frozen_retries.sql` keeps the existing claim and settlement grants.
The scheduled worker can discover due record and tenant IDs across organizations.
Discovery skips expired records and returns no recipient, content, key or submission details.
Claims and the scheduled sweep use the same expiry rule. It reads only its argument and preserves
a definite refusal from a previous worker. Both opening and claiming a message check the
organization under the existing shared status lock.
Only a claim can release the sealed request. Settlement checks the record's organization and call
before storing a wait. The existing seven-argument entry uses the same rules when there is no provider wait.
