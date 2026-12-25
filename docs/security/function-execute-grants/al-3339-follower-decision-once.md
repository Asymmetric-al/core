## AL-3339, ISM-11 — a follower request is decided once

| Function                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.decide_follower_request(uuid, text, uuid, text, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357369000_al3339_follower_decision_once.sql` replaces the command body with `CREATE OR REPLACE`, so its signature, result, owner, empty search path and grants stay as `20270148010000` left them. A decision now matches only a pending request: one that was already answered returns no row and is not changed. Deleting a request is unchanged. Its `public` wrapper is not replaced.
