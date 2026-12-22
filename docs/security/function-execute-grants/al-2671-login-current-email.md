## Functions added and changed by AL-2671 (FR-37, a login's current address)

| Function                                                  | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------- | -------- | ----------------------------------- |
| `private.login_current_email(uuid)`                       | DEFINER  | `postgres` (owner)                  |
| `public.tenant_login_emails(uuid, uuid[])`                | DEFINER  | `postgres` (owner), `service_role`  |
| `public.tenant_member_directory(uuid)`                    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.tenant_member_directory(uuid, uuid[])`            | DEFINER  | `postgres` (owner), `authenticated` |
| `platform.tenant_operators(uuid)`                         | DEFINER  | `postgres` (owner), `authenticated` |
| `private.eve_notification_recipient_eligible(uuid, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.validate_eve_notification_recipient()`            | DEFINER  | `postgres` (owner)                  |
| `private.receipt_has_mailbox(uuid, uuid)`                 | INVOKER  | `postgres` (owner)                  |
| `public.staff_receipt_delivery_states(uuid[], boolean)`   | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_annual_activity(integer)`                   | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_own_donations(integer, integer)`            | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_own_profile(uuid, jsonb, jsonb)`           | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270318010000_al2671_login_current_email.sql` adds the first two functions. `private.login_current_email(uuid)` answers the address in a login's own `auth.users` record, or nothing when that record holds none. `public.tenant_login_emails(uuid, uuid[])` gives the server's service path the same answer, only for logins that hold an account link or a live membership in the organization it is asked about. Browser roles can execute neither.

The migration replaces the other ten in place, so that they take the address from `auth.users` instead of `public.profiles.email`, which keeps the address from before a change of sign-in address. Their signatures, results, callers' checks, volatility, `search_path = ''`, `postgres` owner and grants are unchanged.
