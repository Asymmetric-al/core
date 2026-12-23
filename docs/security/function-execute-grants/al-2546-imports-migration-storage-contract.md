## AL-2546 imports-migration storage contract (Phase 30)

| Function                                   | Security | EXECUTE grantees (exact) |
| ------------------------------------------ | -------- | ------------------------ |
| `private.imports_migration_forward_only()` | INVOKER  | `postgres` (owner)       |

Migration `20270268160500_al2546_imports_migration_storage_contract.sql` adds this trigger function. It refuses a change of a Phase 30 state column that the table's trigger does not declare. It runs with the writer's own rights. No role is granted EXECUTE, because a trigger function runs without it.
