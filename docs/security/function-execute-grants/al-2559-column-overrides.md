## AL-2559 column overrides

| Function                                                                                                  | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364400_al2559_column_overrides.sql` replaces one human command with its signature, owner and grants unchanged. When a column carries a reason for using values that look like an identifier, the command writes the signed-in person's profile and its own clock as author and time, whatever the caller sent. A reason carried over from the current version of the same column keeps its first author and time.
