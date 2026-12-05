## AL-2671 N6 tie-off: the staff session leaf

| Function                                      | Security | EXECUTE grantees (exact)           |
| --------------------------------------------- | -------- | ---------------------------------- |
| `private.staff_session_is_current(uuid,uuid)` | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20261220010000_n6_staff_session_leaf_stable.sql` replaces `private.staff_session_is_current` with `CREATE OR REPLACE`, which keeps its owner and grants. It now reads `statement_timestamp()` instead of `clock_timestamp()` and is marked `STABLE PARALLEL SAFE` instead of `VOLATILE PARALLEL UNSAFE`, so the policy helpers marked `STABLE` above it carry a true mark. The grants are those of `al-2671-n6-staff-session.md`.
