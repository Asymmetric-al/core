## AL-3339 Ministry update create key (ISM-06)

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.create_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_ministry_update(uuid, uuid, text, text, jsonb, text, text, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357365500_al3339_ministry_update_create_key.sql` adds the missionary composer's keyed create. The command is in the own-ministry lane (`begin_human_command(<tenant>, NULL)`), admitted by the catalog gate's reviewed own-ministry list. On every path it checks the tenant, the live assignment, the caller's own ministry and the link between the worker record and the sign-in, then serializes on the caller's key.

An unknown key creates the update through `save_ministry_update` and records it in `private.ministry_update_create_keys`. That table has forced row security, and only `tenant_guard` may read it, insert into it or update its `stored_revision`. A known key with the same words answers the update and writes nothing. With other words it saves them into the same update while that still holds the stored revision, and moves the stored revision on. When the update changed elsewhere, the command writes nothing and answers `changed`.

Both functions revoke `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting. `save_ministry_update` and `submit_ministry_update` are unchanged. `rollback_20270357365500_al3339_ministry_update_create_key.sql` drops both functions and the table; no update is touched.
