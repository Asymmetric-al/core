## AL-2678 caller donor history

| Function                            | Security | EXECUTE grantees (exact)            |
| ----------------------------------- | -------- | ----------------------------------- |
| `public.caller_has_donor_history()` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270108010000_wp5_claim_d_end_signup_membership.sql` adds the caller-only donor history check. Before offering a claim to a login without an active assignment, Core checks for a revoked donor membership or an account link in any organization. The function takes no arguments, reads the authenticated user's ID, and returns one Boolean. It adds no table grant or tenant guard privilege.
