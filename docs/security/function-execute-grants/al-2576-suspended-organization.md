## AL-2576 waiting imports in a suspended organization

| Function                                                     | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.admin_workflow_run_summaries(uuid)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.hold_import(uuid, uuid, bigint, boolean)`      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_file(uuid, uuid, bigint, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_import_job(uuid, uuid)`                   | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.start_waiting_import(uuid, uuid)`              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.stop_import_job(uuid, uuid, text, boolean)`    | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366748_al2576_suspended_organization.sql` distinguishes the ministry’s suspension from the loss of a staff assignment. A waiting worker pauses and checks again. A running import stops with the reason `organization_suspended`. The dashboard can report that code. File reads and row checks record the same reason and can be retried when the ministry has access again. The seven replacements preserve their owners and grants.
