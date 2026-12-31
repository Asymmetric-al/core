## AL-2671 donor account links

| Function                                                                                                                                    | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.protected_link_host(uuid, bigint, text)`                                                                                           | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.protected_link_host_admits(uuid, bigint, text, text)`                                                                              | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.record_mail_communication()`                                                                                                       | DEFINER  | `postgres` (owner)                     |
| `private.require_mail_source(uuid, uuid, jsonb)`                                                                                            | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `public.protected_link_origin(text)`                                                                                                        | DEFINER  | `postgres` (owner), `service_role`     |
| `public.resolve_donor_account_name(text)`                                                                                                   | DEFINER  | `postgres` (owner), `anon`             |
| `public.organization_account_membership(uuid, text)`                                                                                        | DEFINER  | `postgres` (owner), `service_role`     |
| `public.organization_account_site(uuid)`                                                                                                    | DEFINER  | `postgres` (owner), `service_role`     |
| `public.donor_account_addresses(text)`                                                                                                      | DEFINER  | `postgres` (owner), `service_role`     |
| `tenant_guard.press_protected_link(uuid, text, text, bytea, bigint, bytea, bytea, bytea)`                                                   | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.redeem_protected_link(uuid, text, text, bytea, bigint, bytea, bytea)`                                                         | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.read_protected_landing(uuid, text, text, bytea, bigint)`                                                                      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.seal_protected_landing(uuid, text, text, bytea, bigint, bytea)`                                                               | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.open_protected_landing(uuid, text, text, bytea, bigint, text)`                                                                | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.stash_protected_landing_session(uuid, text, text, bytea, bigint, text, uuid, bytea)`                                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.confirm_protected_landing(uuid, text, text, bytea, bigint, text, uuid)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.consume_protected_landing(uuid, text, text, bytea, bigint, text, uuid)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_address_change(uuid, text, text, bytea, bigint, text, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.issue_address_change(uuid, bigint, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.login_confirmation(uuid, text, text, bytea, bigint, uuid, uuid)`                                                              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.issue_account_claim_after_link(uuid, text, bytea, bigint, uuid, bytea)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357366721_al2671_donor_account_links.sql` makes the links in donor mails lead to the organization's own donor account address, once the release step has written a zone to `private.core_surface_hosts.account_zone`. `protected_link_host` answers the address of a new link. `protected_link_host_admits` answers whether the address of an existing link still belongs to its organization: the shared address during the change-over, or a current or earlier address of that organization. The twelve `tenant_guard` commands use this rule for existing links, including when registration starts or resumes after a change of address. They keep their signatures, owner, security and grants.

`organization_account_membership` gives the server the donor account a person has at one organization, active or suspended. A staff or missionary account there is not an answer. `organization_account_site` gives it the website that an active organization's registration mail belongs to. No role is granted anything on the tables beneath them.

Migration `20270357366722_al2671_donor_account_addresses.sql` adds `donor_account_addresses`. It gives the server, for one email address, each organization where that login has a live donor account, with the organization's own address and the login's own email address. The server mails them after it has answered; no answer to a person depends on what it reads. The migration also adds the mail purpose `auth_account_address` to `private.require_mail_source`, `private.record_mail_communication` and the view `tenant_guard.mail_gateway_anchors`, without a change to their owners or grants.
