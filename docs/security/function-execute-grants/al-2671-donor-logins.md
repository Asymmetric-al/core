## AL-2671 donor logins

| Function                                                   | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------- | -------- | ----------------------------------- |
| `private.login_mailbox(uuid)`                              | DEFINER  | `postgres` (owner)                  |
| `private.login_has_donor_account(uuid, uuid)`              | DEFINER  | `postgres` (owner)                  |
| `private.login_by_email(uuid, text)`                       | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.login_on_surface(uuid, text, text)`               | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.login_belongs(uuid, uuid)`                        | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.login_address_taken(uuid, uuid, text)`            | DEFINER  | `postgres` (owner)                  |
| `private.keep_donor_login_address()`                       | DEFINER  | `postgres` (owner)                  |
| `private.keep_donor_login_home()`                          | DEFINER  | `postgres` (owner)                  |
| `private.reserve_donor_login(uuid, text)`                  | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.reserve_donor_login(uuid, text, uuid, text)` | DEFINER  | `service_role`                      |
| `public.reserve_donor_login(text, uuid, text)`             | INVOKER  | `postgres` (owner), `service_role`  |
| `public.login_address_at(uuid, text)`                      | DEFINER  | `postgres` (owner), `service_role`  |
| `public.own_login_mailbox()`                               | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366799_al2671_donor_logins.sql` lets each donor account have a login of its own at the auth server. Such a login has a generated address there; the donor's email address is in `private.donor_logins`, on which no role holds a grant.

`public.reserve_donor_login` gives the server the login to use for one organization and one email address, or a new generated address. It takes no organization from its caller: the wrapper reads it from a stored row, the Site of a registration or a proven sign-in link for that email address. The `tenant_guard` command, owned by the guard, enters that organization, reads the row again under its own policies and refuses when it is another organization's. `private.reserve_donor_login` writes the reservation. `login_address_at` gives it the address to sign in with; for an email address without an account it answers a new generated address, so both answers look alike. `own_login_mailbox` tells signed-in people their own email address: it takes no argument, reads only the row of `auth.uid()` and is listed in `AUTHENTICATED_DEFINERS`.

The migration replaces or edits these functions with their signature, owner, security and grants unchanged: `private.login_confirmed_email`, `private.login_current_email`, `private.login_by_email(text)`, `private.recurring_proof_target`, `private.record_address_change_side`, `private.finish_address_change_request`, `public.login_ids_at_address`, `public.organization_account_membership`, `public.donor_account_addresses`, `public.handle_new_user`, `tenant_guard.admit_link_recipient`, `tenant_guard.issue_protected_link`, `tenant_guard.issue_address_change`, `tenant_guard.admit_recovery_recipient`, `tenant_guard.issue_account_claim_link`, `tenant_guard.bind_sign_in`, `tenant_guard.start_account_claim`, `tenant_guard.redeem_account_claim` and `public.tenant_member_directory(uuid)`.

Migration `20270357366800_al2671_donor_login_release.sql` changes one expression each in `private.keep_donor_login_address` and `tenant_guard.issue_account_claim_link`, with signature, owner, security and grants unchanged. The row of a donor login goes when the auth server deletes the login or marks it deleted, which is refused while the login has an account link or an active membership, and with a zone a claim link goes to the organization's own login alone.
