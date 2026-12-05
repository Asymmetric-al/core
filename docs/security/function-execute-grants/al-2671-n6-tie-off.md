## AL-2671 N6 tie-off: the staff session leaf and its deadlines

| Function                                              | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------- | -------- | ---------------------------------- |
| `private.staff_session_is_current(uuid,uuid)`         | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.staff_session_state(uuid,uuid,uuid,boolean)` | DEFINER  | `postgres` (owner)                 |

Migration `20261220010000_n6_staff_session_leaf_stable.sql` replaces `private.staff_session_is_current` with `CREATE OR REPLACE`, which keeps its owner and grants. It now reads `statement_timestamp()` instead of `clock_timestamp()` and is marked `STABLE PARALLEL SAFE` instead of `VOLATILE PARALLEL UNSAFE`, so the policy helpers marked `STABLE` above it carry a true mark. A session is judged at the start of each statement, so a statement still running at the 60-minute or 12-hour instant is answered as current. How long it may run is the statement timeout of the role that runs it, a hosted setting this repository neither sets nor checks; without one, the limits move by that statement's full run time. The grants are those of `al-2671-n6-staff-session.md`.

Migration `20261220020000_n6_staff_session_deadlines.sql` replaces `private.staff_session_state` with `CREATE OR REPLACE`, which keeps its owner and grants: no role but its owner may execute it, and `public.check_staff_session`, a definer function granted to `authenticated`, reaches it. An active answer now also names `idle_ends_at`, `ends_at` and `checked_at`, the time it answered; its checks and its writes are unchanged.

Migration `20261220030000_n6_assignment_capabilities_parallel_safe.sql` marks `authz.assignment_capabilities(uuid)` `PARALLEL SAFE` with `ALTER FUNCTION`, so `authz.assignment_holds(text)`, marked `PARALLEL SAFE` above it, carries a true mark. Its body, owner and grants are unchanged.
