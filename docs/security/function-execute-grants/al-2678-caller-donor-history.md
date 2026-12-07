## AL-2678 donor claim admission

| Function                            | Security | EXECUTE grantees (exact)            |
| ----------------------------------- | -------- | ----------------------------------- |
| `public.caller_has_donor_history()` | DEFINER  | `postgres` (owner), `authenticated` |

Before offering a claim to a login without an active assignment, Core checks for a revoked donor membership or an account link in any organization. The function takes no arguments, reads the authenticated user's ID, and returns one Boolean. It adds no table grant or tenant guard privilege.
