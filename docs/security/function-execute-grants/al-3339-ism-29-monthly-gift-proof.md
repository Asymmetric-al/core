## AL-3339 ISM-29 monthly gift mailbox proof

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.recurring_proof_target(uuid, uuid, uuid)`                                     | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_recurring_proof(uuid, uuid)`                                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.redeem_recurring_proof(uuid, text, text, bytea)`                         | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `public.request_recurring_proof(uuid, uuid)`                                           | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.issue_recurring_proof_link(uuid, uuid, text, bytea, bytea, bytea, uuid)`       | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.redeem_recurring_proof(uuid, text, text, bytea)`                               | INVOKER  | `authenticated`, `postgres` (owner)     |
| `private.record_mail_communication()`                                                  | DEFINER  | `postgres` (owner)                      |
| `private.require_mail_source(uuid, uuid, jsonb)`                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.mail_link_source_id(text, text)`                                               | DEFINER  | `postgres` (owner), `service_role`      |

Migration `20270357365000_al3339_monthly_gift_proof.sql` adds the first seven functions. They let a signed-in donor prove, with a single-use link, a monthly gift that was matched to them only by its email address. The two donor commands take the organization the request names and find the donor through the caller's own account link. The service entry reads the organization from the stored gift and compares it with the one it is given.

It replaces the last three for the mail purpose `auth_monthly_gift_proof` and the link kind `monthly_gift_proof`. Their owners, security and grants do not change. `private.record_mail_communication()` refuses a purpose it does not know, so it records this one as account access; nobody may call it. `private.require_mail_source` admits the mail only while the link and its proof are both issued to the named login.

`rollback_20270357365000_al3339_monthly_gift_proof.sql` drops the first seven, which then have no grantees, and restores the last three.
