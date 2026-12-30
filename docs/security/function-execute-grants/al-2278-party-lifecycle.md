## AL-2278 party lifecycle and redirects

| Function                                   | Security | EXECUTE grantees (exact)                            |
| ------------------------------------------ | -------- | --------------------------------------------------- |
| `authz.staff_party_name(text, text, text)` | INVOKER  | `postgres` (owner), `authenticated`, `tenant_guard` |
| `private.guard_donor_redirect_kind()`      | DEFINER  | `postgres` (owner)                                  |
| `private.guard_party_merge_survivor()`     | DEFINER  | `postgres` (owner)                                  |
| `private.guard_redirected_donor_move()`    | DEFINER  | `postgres` (owner)                                  |

`20270357472000_al2278_party_lifecycle.sql` adds a name rule that reads
only its arguments. The owner-only triggers check party and donor
survivors and the kinds at both ends of a redirect. The survivor pointer
also uses the existing `private.import_person_touch()` trigger function.
