## AL-2555 the Legal hold

| Function                                                                           | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.list_import_legal_holds(uuid)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.place_import_legal_hold(uuid, uuid, text, uuid, text, date)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.plan_import_storage_holds(uuid, bigint, integer, integer)`                 | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_import_storage_hold(uuid, bigint, uuid, text)`                      | INVOKER  | `postgres` (owner), `service_role`      |
| `public.release_import_legal_hold(uuid, uuid, uuid, text)`                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.artifact_is_held(uuid, text, uuid)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.describe_legal_holds(uuid, uuid)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_storage_hold_job(uuid, uuid, bigint)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.import_stored_files(uuid)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_import_legal_holds(uuid)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lock_legal_holds(uuid, boolean)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.ministry_is_held(uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.open_storage_hold(uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.place_import_legal_hold(uuid, uuid, text, uuid, text, date)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.plan_import_storage_holds(uuid, uuid, bigint, integer, integer)`     | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_import_storage_hold(uuid, uuid, bigint, uuid, text)`          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.release_import_legal_hold(uuid, uuid, uuid, text)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.standing_legal_holds(uuid, text, uuid)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357364645_al2555_legal_hold.sql` adds the Legal hold for a whole ministry or for one import. A signed-in person reaches three commands, which place, release and list a hold. Until Phase 12 the database checks `imports.commit` only, so a tenant administrator can place, list and release a hold by calling the functions directly, without the right to run the Switch and without a record of that use. The server command asks for that right and records its use. The owner of O102 adds `imports.switch` to all three before the first route opens. The list and the answers name the member who placed or released a hold by their sign-in ID, and no person of Asym. The two worker entries plan and record the hold on the stored files, under the lease of the job. Asym's legal role has no way in yet: `tenant_guard.place_legal_hold_as` and `tenant_guard.release_legal_hold_as` know it, and only the guard may call them. The migration also replaces the bodies of `tenant_guard.sweep_answers`, `tenant_guard.report_import_sweep_page`, `tenant_guard.delete_import_sweep_artifact`, `tenant_guard.claim_import_purge`, `tenant_guard.purge_import_chunk` and `public.claim_import_purge`, with the same grants. The view `tenant_guard.import_purge_due` does not read the holds, so the report of that purge still names the batches of a ministry under a hold.
