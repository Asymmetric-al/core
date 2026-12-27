## AL-2568 Imports list outcomes

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366526_al2568_imports_list_outcomes.sql` replaces the AL-2562 read to count recorded updates and confirmed rows that require no write. It preserves the caller check, owner and grants. The public wrapper is unchanged.
