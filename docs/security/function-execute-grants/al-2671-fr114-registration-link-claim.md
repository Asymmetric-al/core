## AL-2671 FR114: the registration link adds the giving history

| Function                                                                                      | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.issue_account_claim_after_link(text, bytea, bigint, uuid, bytea)`                     | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.issue_account_claim_after_link(uuid, text, bytea, bigint, uuid, bytea)`         | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.issue_registration_link(uuid, uuid, text, text, bytea, bytea, integer)`               | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.issue_registration_link(uuid, bigint, uuid, text, text, bytea, bytea, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.link_names_giving_history(text)`                                                      | DEFINER  | `postgres` (owner), `service_role`     |
| `public.reset_unconfirmed_login(uuid)`                                                        | DEFINER  | `postgres` (owner), `service_role`     |
| `public.reserve_login_finish(uuid)`                                                           | DEFINER  | `postgres` (owner), `service_role`     |
| `public.begin_login_confirmation(text, text, bytea, bigint, uuid, uuid)`                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.open_login_confirmation(text, text, bytea, bigint)`                                   | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.login_confirmation(uuid, text, text, bytea, bigint, uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `service_role` |
| `private.login_confirmation_attempt(uuid, uuid, uuid)`                                        | DEFINER  | `postgres` (owner), `tenant_guard`     |

Migration `20270357366623_al2671_registration_link_claims_record.sql` adds all eleven. The server calls `public.issue_account_claim_after_link` with the service key after the registration landing has saved the password. The command checks the open link’s kind, organization, surface, host, generation, recipient, confirmed address and login epoch. The email must have named giving history. A token can be issued only for an eligible pending claim. The login itself redeems it through `public.redeem_account_claim`.

The service receives the organization ID and whether the token was issued. If no token was issued and a match still qualifies, the service also receives `retry: true` so it can keep the landing open. This check grants no access. Each retry runs the claim checks again. The signed-in command `start_account_claim` still gives the same receipt whether or not it opened a claim.

`issue_registration_link` stores a registration link the way `issue_site_protected_link` does and sets `protected_action_links.names_giving_history`; no other function sets it, and `link_names_giving_history` reads it for the page, as a definer, so the service key still reads two columns of the table. `issue_site_protected_link` keeps its signature, its answer and its grants, and a link it stores finishes an account alone.

`reset_unconfirmed_login` takes the password, the names and the picture from one login that awaits its confirmation, and answers whether it was waiting (with its address), confirmed or unknown. It is a definer because the service key may neither read nor write `auth.users`, and it is the only function that writes that table: it locks the login's row first, so a call that arrives after the confirmation changes nothing. `reserve_login_finish` takes the link issuance lease for one login and sets it to thirty seconds in the same transaction. It also waits for an earlier password write and tells the service whether the confirmed login has a password. Before confirmation it returns `null` for this field. The service gets no password or hash. The function needs definer rights to read the login under a shared row lock.

The two confirmation wrappers resolve the organization from the stored selector. The guard checks the exact live landing, the recipient’s current epoch and the invitation where applicable. Its private helper needs definer rights to read the login and lease under shared locks and to keep one attempt per login. It grants no access to the login or lease tables. Only a passwordless signup confirmed during the recorded reservation, with a provider sign-in since the attempt began, can reopen its first seal. Another valid registration or invitation for that login can be asked to wait while the reservation is live. That reply carries no user ID or sealed credential. The browser receives no token or extra cookie.
