## AL-2671 donor account links

| Function                                                       | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.protected_link_host(uuid, bigint, text)`              | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.protected_link_host_admits(uuid, bigint, text, text)` | DEFINER  | `postgres` (owner), `tenant_guard` |
| `public.protected_link_origin(text)`                           | DEFINER  | `postgres` (owner), `service_role` |
| `public.resolve_donor_account_name(text)`                      | DEFINER  | `postgres` (owner), `anon`         |
| `public.organization_account_membership(uuid, text)`           | DEFINER  | `postgres` (owner), `service_role` |
| `public.organization_account_site(uuid)`                       | DEFINER  | `postgres` (owner), `service_role` |
| `public.donor_account_addresses(text)`                         | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366721_al2671_donor_account_links.sql` makes the links in donor mails lead to the organization's own donor account address, once the release step has written a zone to `private.core_surface_hosts.account_zone`. `protected_link_host` answers the address of a new link. `protected_link_host_admits` answers whether the address of an existing link still belongs to its organization: the shared address during the change-over, or a current or earlier address of that organization. The eleven `tenant_guard` commands that compared the two addresses now ask it; their signatures, owner, security and grants are unchanged.

`organization_account_membership` gives the server the donor account a person has at one organization, active or suspended. A staff or missionary account there is not an answer. `organization_account_site` gives it the website that an active organization's registration mail belongs to. No role is granted anything on the tables beneath them.

Migration `20270357366722_al2671_donor_account_addresses.sql` adds `donor_account_addresses`. It gives the server, for one email address, each organization where that login has a live donor account, with the organization's own address and the login's own email address. The server mails them after it has answered; no answer to a person depends on what it reads. The migration also adds the mail purpose `auth_account_address` to `private.require_mail_source`, `private.record_mail_communication` and the view `tenant_guard.mail_gateway_anchors`, without a change to their owners or grants.
