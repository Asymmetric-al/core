## AL-620 CRM audit history and erasable values

| Function                                                            | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.guard_crm_audit_values()`                                  | INVOKER  | `postgres` (owner)                 |
| `private.crm_audit_history(uuid, text, uuid)`                       | INVOKER  | `postgres` (owner)                 |
| `private.erase_crm_audit_values(uuid, text, uuid)`                  | INVOKER  | `postgres` (owner)                 |

`20270357415000_al620_audit_values.sql` keeps the existing person writer's grants. The guard can insert the private values for a new event. Only the owner can read or clear them, and both functions require the entered tenant and the exact resource type and ID. Clearing leaves the event and a timestamp in place. No application command invokes either function. ADR-0239 keeps account closure separate from the tenant's erasure decision.
