## AL-2671 posted gift change history (R30c)

| Function                                                               | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.posted_gift_change_history(uuid, uuid)`                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_gift_is_corrected(uuid, uuid)`                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270329010000_al2671_r30c_gift_change_history.sql` adds the two private readers and replaces the third in place as its owner, with the same signature, marks and grants. The history reader answers `NULL` unless the request's assignment is finance or a tenant administrator of the tenant it is given, the rule the `posted_gift_successors` policy uses. The other private reader answers only whether a correction exists. The replaced reader adds `history`, `historyTruncated`, `corrected` and `originalAmountCents` to its answer.

The migration also aligns the column privileges of `public.posted_gift_entries` with `posted_gift_successors`: `authenticated` selects it by column, without `entry_reason`, `actor_user_id` and `actor_assignment_id`. The rollback file restores the earlier body and grants and drops the two private readers.
