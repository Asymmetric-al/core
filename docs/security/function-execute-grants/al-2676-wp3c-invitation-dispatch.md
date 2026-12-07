## AL-2676 WP3c invitation dispatch

| Function                                                                             | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `public.mint_member_invitation(uuid,integer)`                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `private.check_member_invitation_accept_host()`                                      | DEFINER  | `postgres` (owner)                     |
| `private.mail_bare_address(text)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.member_invitation_handoff_allowed(uuid,text)`                               | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.member_invitation_sender_ready(uuid)`                                       | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.mint_member_invitation(uuid,uuid,integer)`                             | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.prepare_member_invitation(uuid,text,text,text,boolean,text,uuid,text)` | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270114010000_wp3c_invitation_dispatch.sql` prepares invitation dispatch without activating the human entry. The service-only worker derives the tenant from the dispatch row and mints once.
