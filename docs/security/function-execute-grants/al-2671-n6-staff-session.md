## AL-2671 staff session and fresh proof

| Function                                         | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------ | -------- | ----------------------------------- |
| `private.staff_session_state(uuid,uuid,uuid)`    | DEFINER  | `postgres` (owner)                  |
| `public.check_staff_session(uuid)`               | DEFINER  | `postgres` (owner), `authenticated` |
| `public.record_staff_proof(uuid,uuid,uuid,text)` | DEFINER  | `postgres` (owner), `service_role`  |

Migration `20261205010000` binds a proof to the login, provider session and organization. The authenticated check derives the login and session from verified JWT claims. Core records the proof after a successful credential check and a fresh membership and session check.
