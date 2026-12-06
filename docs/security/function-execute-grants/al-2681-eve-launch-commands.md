## Functions added, replaced or dropped by AL-2681 (the Eve human commands, pull request C: the launch commands and the budget emergency grant)

| Function                                                                                                                                                      | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.create_eve_launch_manifest(uuid, uuid, jsonb, jsonb, text)`                                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.engage_eve_emergency_off(uuid, bigint, text)`                                                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_eve_budget_emergency_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.expire_eve_launch_canary(uuid, uuid)`                                                                                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.expire_eve_launch_manifest(uuid, uuid)`                                                                                                         | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `platform.set_eve_release_control(uuid, text, bigint, text)`                                                                                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.grant_eve_launch_permission(uuid, uuid, text, boolean, text)`                                                                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.review_eve_launch_manifest(uuid, uuid, text, text, text)`                                                                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.activate_eve_launch_manifest(uuid, uuid, text, text, text, text, text, bigint, text, text, bigint, text)`                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.close_eve_launch_canary(uuid, uuid, text, jsonb, text)`                                                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.create_eve_launch_manifest(uuid, jsonb, jsonb, text)`                                                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.engage_eve_emergency_off(bigint, text)`                                                                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_eve_release_control(text, bigint, text)`                                                                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.grant_eve_launch_permission(uuid, text, boolean, text)`                                                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_eve_launch_manifest(uuid, text, text, text)`                                                                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.activate_eve_launch_manifest(uuid, text, text, text, text, text, bigint, text, text, bigint, text)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.close_eve_launch_canary(uuid, text, jsonb, text)`                                                                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.due_eve_launch_canaries(integer)`                                                                                                                     | INVOKER  | `postgres` (owner), `service_role`      |
| `public.expired_eve_launch_manifests(integer)`                                                                                                                | INVOKER  | `postgres` (owner), `service_role`      |
| `public.expire_eve_launch_canary(uuid)`                                                                                                                       | INVOKER  | `postgres` (owner), `service_role`      |
| `public.expire_eve_launch_manifest(uuid)`                                                                                                                     | INVOKER  | `postgres` (owner), `service_role`      |
| `private.eve_governance_policy_status()`                                                                                                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_operational_budget_id(text, text)`                                                                                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_policy_permission_held(uuid, uuid, text)`                                                                                                        | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_release_stop(uuid, text, bigint, text, text, uuid, text, uuid)`                                                                                  | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_launch_operator_profile(uuid, uuid)`                                                                                                             | DEFINER  | `postgres` (owner)                      |
| `public.set_eve_release_safety_control(uuid, text, bigint, text, uuid, text, uuid, text, text, text)`                                                         | DEFINER  | `postgres` (owner), `service_role`      |
| `public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)` | DEFINER  | `postgres` (owner), `service_role`      |
| `authz.assignment_capabilities(uuid)`                                                                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.create_eve_launch_manifest(uuid, uuid, jsonb, jsonb, text, uuid, text, uuid, text, text, text)`                                                       | DEFINER  | none (dropped)                          |
| `public.grant_eve_launch_permission(uuid, uuid, text, boolean, text, uuid, text, uuid, text, text, text)`                                                     | DEFINER  | none (dropped)                          |
| `public.review_eve_launch_manifest(uuid, uuid, text, text, text, uuid, text, uuid, text, text, text)`                                                         | DEFINER  | none (dropped)                          |
| `public.activate_eve_launch_manifest(uuid, uuid, text, text, text, text, text, bigint, text, text, bigint, text, uuid, text, uuid, text, text, text)`         | DEFINER  | none (dropped)                          |
| `public.close_eve_launch_canary(uuid, uuid, text, jsonb, text, uuid, text, uuid, text, text, text)`                                                           | DEFINER  | none (dropped)                          |
| `public.expire_eve_launch_manifests(integer)`                                                                                                                 | DEFINER  | none (dropped)                          |
| `public.has_eve_launch_permission(uuid, uuid, text)`                                                                                                          | DEFINER  | none (dropped)                          |
| `public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)`   | DEFINER  | none (dropped)                          |
| `public.create_eve_budget_emergency_override(text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)`        | DEFINER  | none (dropped)                          |

Migration `20270101010000_eve_launch_commands.sql` moves Eve's launch family
and the budget emergency grant off the service key. A launch manifest,
emergency off and the budget emergency grant are human commands under
`eve.manage`: each guard command opens with `tenant_guard.begin_human_command`
and its `postgres`-owned invoker wrapper takes no organization or actor. The
platform launch steps (release control, launch permissions, review,
activation and canary close) are `platform` commands: each opens with
`platform.require_operator()`, then `private.eve_launch_operator_profile`
finds, through `authz.caller_assignment`, the operator's one live staff row
in the request's organization under a current staff session, which must hold
`eve.manage`, and refuses (`42501`) otherwise; that helper is executable
by its owner alone. The watchdog and the retention run list due launches and
expired manifests with their organization and expire each through a worker
command anchored on the row. Every new function has an empty search path and
revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before
it grants.

`public.set_eve_release_safety_control` is replaced with its owner, signature
and grant kept, for the build before this one: it still stops Eve (disable
and emergency off) through `private.eve_release_stop`, and refuses to clear
emergency off (`invalid_eve_release_safety_control`).
`public.apply_eve_model_budget_override` is replaced with its owner,
signature and grant kept: it now takes a transaction lock on the grant's
identity before its first lookup, so a retry sent while the first call is
still open answers that grant. `public.expire_eve_launch_canaries()` and
`public.assert_eve_launch_profile(uuid, uuid, text)` stay unchanged for the
build before this one; the canary expiry takes no argument. The nine old
service-key commands are dropped. `public.create_eve_budget_emergency_override`
had no caller left in this build. `authz.assignment_capabilities(uuid)` is
not changed: it stays a `postgres`-owned invoker that only `tenant_guard` may
execute, and the human commands reach it through
`tenant_guard.begin_human_command`.
