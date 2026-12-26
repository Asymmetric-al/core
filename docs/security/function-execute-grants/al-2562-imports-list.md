## AL-2562 Imports list

| Function                                                                                        | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357365565_al2562_imports_list.sql` adds one human read. It opens with `tenant_guard.begin_human_command(<tenant>, 'imports.commit')` and answers with one page of the ministry's People imports, Gift files and Switch runs, their number and the values the filters offer. Every other kind stays out of all three. It gives no file name, column header or cell value, and no ID in place of a starter's name. The ID of a person who started none of the listed imports is treated as no filter, so an ID of another organization and an unknown ID get the same answer. The guard gains no table, column or function privilege.
