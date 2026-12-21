## AL-2671 import purge (foundation review FR-06)

| Function                                                 | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------- | -------- | ---------------------------------- |
| `claim_import_purge()`                                   | INVOKER  | `postgres` (owner), `service_role` |
| `private.enforce_import_rows_lifecycle()`                | DEFINER  | `postgres` (owner)                 |
| `purge_import_chunk(uuid,bigint,text)`                   | INVOKER  | `postgres` (owner), `service_role` |
| `tenant_guard.claim_import_purge(uuid,uuid)`             | DEFINER  | `service_role`                     |
| `tenant_guard.import_batch_status(uuid,uuid,bigint)`     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.purge_import_chunk(uuid,uuid,bigint,text)` | DEFINER  | `service_role`                     |

Migration `20270258010000_al2671_import_purge.sql` adds the import worker's purge step. The `tenant_guard` role owns the two new commands in that schema; the migration revokes its own EXECUTE privilege on them and grants execution to `service_role` only, like the other worker commands. The two `public` wrappers find the batch's organization through `tenant_guard.import_batch_anchors` and grant execution to `service_role` only. No signed-in role can claim or run a purge.

The migration replaces the bodies of `private.enforce_import_rows_lifecycle()`, which now also admits the expired delete for a stopped batch, and `tenant_guard.import_batch_status(uuid,uuid,bigint)`, which reports a recorded purge problem. Their owners and grants are unchanged from the AL-2686 WP13 contract.
