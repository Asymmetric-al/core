## AL-612 CRM task queue reader

| Function                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.crm_task_assignments(uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.crm_task_rows(uuid, text)`        | INVOKER  | `postgres` (owner), `authenticated`     |

`20270357475155_al612_crm_tasks.sql` adds no table or column grants. `tenant_guard.crm_task_assignments` enters the caller's selected staff assignment with `admin.crm.manage` via `tenant_guard.begin_human_command`, reuses `tenant_guard`'s existing `SELECT` grants on `public.mission_control_tasks` (`20261123030300`) and `public.mission_control_attention_items` (`20270357364050`, without `summary` or `details`), enforces the same per-`issue_type` capability gates (`contributions.apply_corrections` and `payments.manage_account`) as the staff attention policy, and exposes only task lifecycle, due timestamp, and caller-assignment booleans (`assigned_to_me`, `is_assigned`) for open projected tasks. `public.crm_task_rows` runs as `SECURITY INVOKER` so safe summaries are read strictly through the caller's live RLS policy on `public.mission_control_attention_items`, excluding synthetic rows, retired `crm_post_failed` items, unprojected operational tasks, raw task descriptions, and `member_care%` sources.
