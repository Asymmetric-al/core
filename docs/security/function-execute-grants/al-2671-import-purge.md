## AL-2671 import purge (foundation review FR-06)

| Function                                                 | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------- | -------- | ---------------------------------- |
| `claim_import_purge()`                                   | INVOKER  | `postgres` (owner), `service_role` |
| `private.enforce_import_rows_lifecycle()`                | DEFINER  | `postgres` (owner)                 |
| `private.renew_import_check_purge()`                     | INVOKER  | `postgres` (owner)                 |
| `private.set_import_purge_deletes(boolean,text)`         | INVOKER  | `postgres` (owner)                 |
| `purge_import_chunk(uuid,bigint,text)`                   | INVOKER  | `postgres` (owner), `service_role` |
| `report_import_purge()`                                  | INVOKER  | `postgres` (owner), `service_role` |
| `tenant_guard.claim_import_purge(uuid,uuid)`             | DEFINER  | `service_role`                     |
| `tenant_guard.import_batch_status(uuid,uuid,bigint)`     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.issue_import_upload(uuid,text,uuid)`       | DEFINER  | `authenticated`                    |
| `tenant_guard.purge_import_chunk(uuid,uuid,bigint,text)` | DEFINER  | `service_role`                     |

Migration `20270258010000_al2671_import_purge.sql` adds the import worker's purge step, report-only until the owner turns deletion on. The `tenant_guard` role owns the two new commands in that schema; the migration revokes its own EXECUTE privilege on them and grants execution to `service_role` only, like the other worker commands. The `public` claim and step wrappers find the batch's organization through `tenant_guard.import_batch_anchors`, the report reads the view `tenant_guard.import_purge_due`, and all three grant execution to `service_role` only. No signed-in role can claim, run or read a purge.

`private.set_import_purge_deletes(boolean,text)` is the owner's switch. Only its owner, `postgres`, may execute it; it changes the one row of `private.import_purge_settings`, which no other role may read or change, and writes one audit row. The `public` claim, step and report read the switch through the view `tenant_guard.import_purge_mode`, which only `service_role` may read; the `tenant_guard` commands do not read it.

The migration replaces the bodies of `private.enforce_import_rows_lifecycle()`, which now also admits the expired delete for a stopped batch, `tenant_guard.import_batch_status(uuid,uuid,bigint)`, which reports the purge problem, the discard date and whether the batch was discarded, and `tenant_guard.issue_import_upload(uuid,text,uuid)`, whose retry moves the purge date. Their owners and grants are unchanged from the AL-2686 WP13 contract; `tenant_guard` holds EXECUTE on `issue_import_upload` only inside the migration's transaction, to replace the body.

`private.renew_import_check_purge()` is the trigger function of `renew_import_check_purge_row` on `private.import_batches`, which restarts a check's 14 days when it pauses or resumes during validation. Only its owner, `postgres`, may execute it; a trigger needs no caller grant, and the function only sets the row's new `purge_at`.
