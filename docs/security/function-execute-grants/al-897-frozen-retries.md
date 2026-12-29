## AL-897 sealed mail delivery

| Function                                                                                      | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.mail_frozen_due(integer, text, text, text, text[])`                                   | DEFINER  | `service_role`, `postgres` (owner)     |
| `public.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)`       | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)` | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)`                              | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)`                | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357522200_al897_frozen_retries.sql` keeps the existing claim and settlement grants.
The scheduled worker can discover due record and tenant IDs across organizations.
Discovery expires old messages and returns no recipient, content, key or submission details.
Only a claim can release the sealed request. Settlement checks the record's organization and call
before storing a wait. The existing seven-argument entry uses the same rules when there is no provider wait.
