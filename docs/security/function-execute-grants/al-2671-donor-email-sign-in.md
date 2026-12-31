## AL-2671 FR59 and FR87: donor sign-in by mail

| Function                                                                              | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.issue_sign_in(uuid, uuid, text, text, bytea, bytea, integer)`                 | INVOKER  | `postgres` (owner), `service_role`     |
| `public.redeem_sign_in(uuid, text, bytea, bytea, bytea)`                              | INVOKER  | `postgres` (owner), `service_role`     |
| `public.bind_sign_in(uuid, text, bytea, uuid)`                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `public.release_sign_in(uuid, text, bytea)`                                           | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.issue_sign_in(uuid, text, text, bytea, bytea, integer)`                 | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.redeem_sign_in(uuid, text, bytea, bytea, bytea)`                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.bind_sign_in(uuid, text, bytea, uuid)`                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.release_sign_in(uuid, text, bytea)`                                     | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.take_sign_in_mail(text, text)`                                                | DEFINER  | `postgres` (owner), `service_role`     |
| `public.take_link_issuance(text, text)`                                               | DEFINER  | `postgres` (owner), `service_role`     |
| `private.count_link_issuance(text, text, integer)`                                    | DEFINER  | `postgres` (owner)                     |
| `private.donor_account_host(uuid)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.issue_account_claim_after_link(uuid, text, bytea, bigint, uuid, bytea)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.mail_link_source_id(text, text)`                                              | DEFINER  | `postgres` (owner), `service_role`     |
| `private.require_mail_source(uuid, uuid, jsonb)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.record_mail_communication()`                                                 | DEFINER  | `postgres` (owner)                     |

Migration `20270357366759_al2671_donor_email_sign_in.sql` adds the first twelve of these except `take_link_issuance`. On an organization's own donor address the server stores one link and one code for a mailbox, proves the mailbox by either of them, names the confirmed login of that mailbox, and gives a proof back that led to no session. No browser role calls any of them.

`public.take_link_issuance` keeps its signature, owner, answers and grants. Its body moves to `private.count_link_issuance`, which only the two public counters call, as their owner: `take_link_issuance` with the limit it had for one visitor, `take_sign_in_mail` with 30. The migration also replaces `tenant_guard.issue_account_claim_after_link`, `public.mail_link_source_id`, `private.require_mail_source` and `private.record_mail_communication` and the view `tenant_guard.mail_gateway_anchors`, without a change to their owners or grants.
