## AL-2278 party lifecycle and redirects

| Function                                   | Security | EXECUTE grantees (exact)                            |
| ------------------------------------------ | -------- | --------------------------------------------------- |
| `authz.staff_party_name(text, text, text)` | INVOKER  | `postgres` (owner), `authenticated`, `tenant_guard` |
| `private.guard_donor_redirect_kind()`      | DEFINER  | `postgres` (owner)                                  |
| `private.guard_redirected_donor_move()`    | DEFINER  | `postgres` (owner)                                  |

`20270357472000_al2278_party_lifecycle.sql` adds a name rule that reads
only its arguments. The two triggers check the parties at both ends of a
redirect without giving writers read or lock privileges on other rows.
