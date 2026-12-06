## AL-2681 WP8c2 local giving reconciliation

| Function                                                  | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------- | -------- | --------------------------------------- |
| `public.run_local_giving_reconciliation(uuid)`            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.run_local_giving_reconciliation(uuid,uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20261230010000_wp8c2_local_reconciliation.sql` lets a signed-in staff member page through local payment evidence. The public wrapper takes only an optional intake cursor and forwards the requested tenant only when both selection headers are present. The guarded function checks that assignment and its staff session against the requested organization, locks the live membership, and rechecks `admin.gifts.manage` before reading even a cursor. Neither function grants execution to anonymous callers or the service role.
