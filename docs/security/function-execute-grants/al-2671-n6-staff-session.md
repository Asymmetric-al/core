## AL-2671 N6 staff session and fresh proof

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `private.staff_session_state(uuid,uuid,uuid,boolean)` | DEFINER  | `postgres` (owner)                  |
| `public.check_staff_session(uuid,boolean)`            | DEFINER  | `postgres` (owner), `authenticated` |
| `public.record_staff_proof(uuid,uuid,uuid,text)`      | DEFINER  | `postgres` (owner), `service_role`  |
| `private.staff_session_is_current(uuid,uuid)`         | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.staff_proof_is_fresh(uuid,uuid,uuid)`        | DEFINER  | `postgres` (owner), `tenant_guard`  |

Migration `20261205010000_n6_staff_sessions.sql` binds a proof to the login, provider session and organization. The authenticated check derives the login and session from verified JWT claims. Core records the proof after a successful credential check and a fresh membership and session check.
