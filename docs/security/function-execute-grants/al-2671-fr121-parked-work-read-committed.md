## AL-2671 FR121 (finding FR-121) READ COMMITTED guard on parked work decisions

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357366575_al2671_parked_work_read_committed.sql` replaces `tenant_guard.resolve_parked_provider_work` in place to refuse transaction isolation levels other than `READ COMMITTED` with SQLSTATE `25001` (`read_committed_required`) right after `tenant_guard.begin_human_command`. Its signature, owner, `SECURITY DEFINER`, `search_path` and `EXECUTE` grants do not change.
