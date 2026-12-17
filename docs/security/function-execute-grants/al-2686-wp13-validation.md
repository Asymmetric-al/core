## AL-2686 WP13 validation

| Function                                                   | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270241010000_al2686_wp13_validation.sql` runs validation under the staging command's tenant scope. The replacement preserves the existing owner and EXECUTE grants. The import worker has no direct access to the validator.
