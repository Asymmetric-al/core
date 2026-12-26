## AL-3339 review point B: automatic Eve admin memory saves stop on Active runs

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.create_eve_admin_memory_entry(uuid, text, text, text, text, text, uuid)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_eve_admin_memory(text, text, text, text, text, uuid, text, uuid, text, uuid, text, text)` | DEFINER  | `postgres` (owner), `service_role`      |

Migration `20270357365570_al3339_eve_memory_active_runs.sql` patches both functions in place through `pg_get_functiondef` + `replace`, so their signatures, owners, grants, `SECURITY DEFINER` and `search_path` stay the same. Each patch refuses unless the production-writes gate text occurs exactly once. The added line reads `kill_switch_state -> 'active_runs'` with `COALESCE(..., TRUE)` so a missing key still blocks, matching the owner's decision that automatic saves stop when Active runs is stopped.

The grants above are unchanged from `al-2677-wp4b-wave2b-eve.md` (for `tenant_guard.create_eve_admin_memory_entry`) and from `20260718013531_eve_admin_memory_tracer.sql` (for `public.create_eve_admin_memory`, kept at `service_role` because the application does not call that legacy function). No regeneration of `packages/database/types/supabase.generated.ts` is required because neither signature changes.

The rollback file reverses both patches in place.
