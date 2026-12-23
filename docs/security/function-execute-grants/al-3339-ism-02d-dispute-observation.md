## AL-3339 ISM-02d deferred dispute reconciliation

| Function                                                  | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270311160000_al3339_reconcile_dispute_observation.sql` keeps the row returned by an update to a dispute whose status is unchanged. The existing evidence checks use the accepted observation time when reconciling earlier reviews. The migration and its rollback preserve the worker grants, lock order and attempt limits. Neither rewrites stored events.
