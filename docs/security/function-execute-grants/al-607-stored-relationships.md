## AL-607 stored relationships

| Function                                                                                                               | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.crm_derived_relationship_kinds()`                                                                             | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.crm_relationship_roles_valid(text[])`                                                                         | INVOKER  | `postgres` (owner)                 |
| `private.crm_relationship_type_seed()`                                                                                 | INVOKER  | `postgres` (owner)                 |
| `private.crm_relationship_types_after_tenants()`                                                                       | DEFINER  | `postgres` (owner)                 |
| `private.crm_relationship_types_before_tenant_delete()`                                                                | DEFINER  | `postgres` (owner)                 |
| `private.crm_relationship_problem(uuid, uuid, uuid, uuid, text, boolean)`                                              | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.check_crm_relationship()`                                                                                     | INVOKER  | `postgres` (owner)                 |
| `private.lock_crm_relationship(uuid, uuid)`                                                                            | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.audit_crm_relationship(uuid, uuid, uuid, uuid, text, text, jsonb, jsonb)`                                     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.add_crm_relationship(uuid, text, uuid, uuid, text, boolean, timestamp with time zone, uuid, uuid, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.end_crm_relationship(uuid, uuid, timestamp with time zone, uuid, uuid, text)`                            | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.change_crm_relationship_role(uuid, uuid, text, boolean, uuid, uuid, text)`                               | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366708_al607_stored_relationships.sql` adds three internal writers.
The guard reads the catalog and can insert edges or update only their role,
primary mark, end time and update time. The two tenant triggers need owner
rights to maintain the catalog. No request role can call these functions.
