## Functions added by AL-2681 (WP8b pull request 3, P3b-2a: auth mail through the gateway)

| Function                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------- | -------- | ---------------------------------- |
| `public.login_ids_at_address(text)` | DEFINER  | `postgres` (owner), `service_role` |

`20261215010000_wp8b_3_p3b_2a_auth_mail_records.sql` creates
`public.login_ids_at_address`, owned by postgres with an empty search path. It
answers, as an array of ids and nothing else, every login whose address in
`auth.users` has the same `public.normalize_email` key as the given address,
SSO and deleted logins included. The consent read of a typed address (an
invitation, the new address of a change of sign-in e-mail, a test send) calls
it through the service client and then reads those logins' donors inside the
organization, so the login comes from the identity provider's current record
rather than the profile's stored address. The migration revokes `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting. No grant
on any table changes.
