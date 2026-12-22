## AL-3339 Ministry update withdrawal (ISM-16)

| Function                                                                                       | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.review_ministry_update(tenant_guard.command_context, uuid, text, integer, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270311130000_al3339_ministry_update_withdrawal.sql` replaces the review helper in place. A reviewer can withdraw only an approved update. The helper checks the locked row so a stale withdrawal preserves a new submission or rejection. The owner and grants stay unchanged.
