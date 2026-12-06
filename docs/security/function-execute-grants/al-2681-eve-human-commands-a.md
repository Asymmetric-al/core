## Functions added or dropped by AL-2681 (the Eve human commands, pull request A)

| Function                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.prepare_eve_replay_artifact(uuid, uuid, text, text)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.complete_eve_replay_artifact(uuid, uuid, text, bigint, text)`          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.abandon_eve_replay_artifact(uuid, uuid)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_retention_hold(uuid, text, text, text, text)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.clear_eve_retention_hold(uuid, uuid, text)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.prepare_eve_replay_artifact(uuid, text, text)`                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.complete_eve_replay_artifact(uuid, text, bigint, text)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.abandon_eve_replay_artifact(uuid)`                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_eve_retention_hold(text, text, text, text)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.clear_eve_retention_hold(uuid, text)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.eve_retention_category(text)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.prepare_eve_replay_artifact(uuid, uuid, uuid, text, uuid, text, text, text)` | DEFINER  | none (dropped)                          |
| `public.complete_eve_replay_artifact(uuid, uuid, uuid, text, text, bigint, text)`    | DEFINER  | none (dropped)                          |
| `public.set_eve_retention_hold(uuid, uuid, text, text, text, text, text)`            | DEFINER  | none (dropped)                          |
| `public.clear_eve_retention_hold(uuid, uuid, uuid, text, text)`                      | DEFINER  | none (dropped)                          |
| `public.assert_eve_retention_actor(uuid, uuid, text)`                                | DEFINER  | none (dropped)                          |

Migration `20261224010000_eve_retention_human_commands.sql` makes storing an
Eve replay artifact and setting or clearing a retention hold human commands
under `eve.manage`. Each guard command opens with
`tenant_guard.begin_human_command`; each public wrapper is a `postgres`-owned
invoker that passes `authz.request_tenant_id()` and takes no organization or
actor. `anon`, `authenticated` and `service_role` are revoked by name before
`authenticated` is granted. `private.eve_retention_category` answers one
category's retention for the guard alone. The four service-key functions with
actor arguments and `public.assert_eve_retention_actor`, which only they
called, are dropped.

The service key loses `INSERT`, `UPDATE` and `DELETE` on
`public.eve_replay_artifacts`, `public.eve_retention_holds`,
`public.eve_retention_lifecycle_events` and `public.eve_retention_categories`
and keeps `SELECT` there. `tenant_guard` gains the column grants listed in
`docs/security/tenant-guard.md`.
