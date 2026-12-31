## AL-2586 what an import changes

| Function                                                                                                      | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.imports_deletion_rule_version()`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)`                                              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.standing_legal_holds(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.store_held_review(public.imports_migration_imports, public.imports_migration_held_rows, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.store_import_effects(public.imports_migration_imports, jsonb, text, uuid)`                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.sweep_artifact_size(uuid, text, uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.sweep_sources()`                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270357366758_al2586_import_effects.sql` adds `store_import_effects`. The eight other functions are replaced with their signatures, owners and grants unchanged.

`store_import_effects` is the only function that writes `public.imports_migration_import_effects` and `public.imports_migration_reversal_prior_values`. Only the guard may execute it, and only `record_import_outcomes` and `store_held_review` call it, in the transaction that stores the outcome of the row. They give it the person, the planned changes and the outcome from stored data. The worker sends the effects. One that does not fit its kind, the person, the planned change or the outcome is refused, and no refusal names a value. Both callers compare the number of stored effects with the number in the outcome and refuse the whole call when the two differ.

The guard gains `SELECT` and `INSERT` on both tables. It gains `DELETE` only on the earlier values, for `delete_sweep_piece`. No role changes or deletes an effect.
