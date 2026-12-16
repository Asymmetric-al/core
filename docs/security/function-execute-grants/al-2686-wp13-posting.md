## AL-2686 WP13 posting

| Function                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.commit_import(uuid,uuid,text,jsonb,text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.import_enabled()`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.post_import_gift(uuid,uuid,bigint)`       | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270243010000_al2686_wp13_posting.sql` replaces the three bodies in place and keeps every grant. `tenant_guard.post_import_gift` now posts one staged import gift with its lines and binding, and pauses the batch without writing when the row conflicts. `tenant_guard.commit_import` also refuses with `dry_run_stale` a batch whose source another batch committed after it was created. `tenant_guard.import_enabled` now returns true. To replace `commit_import`, the owner grants itself EXECUTE inside the migration's transaction and revokes it afterwards, so the function's grants end as they began.
