## Functions added, replaced or dropped by AL-2681 (the Eve human commands, pull request C: the launch commands and the budget emergency grant)

| Function                                                                                                                                                      | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.create_eve_launch_manifest(uuid, uuid, jsonb, text)`                                                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.engage_eve_emergency_off(uuid, bigint, text)`                                                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_eve_budget_emergency_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.expire_eve_launch_canary(uuid, uuid)`                                                                                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.expire_eve_launch_manifest(uuid, uuid)`                                                                                                         | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `platform.set_eve_release_control(uuid, text, bigint, text)`                                                                                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.grant_eve_launch_permission(uuid, uuid, text, boolean, text)`                                                                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.review_eve_launch_manifest(uuid, uuid, text, text, text)`                                                                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.activate_eve_launch_manifest(uuid, uuid, text, uuid, bigint, text)`                                                                                 | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.close_eve_launch_canary(uuid, uuid, text, jsonb, text)`                                                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.create_eve_launch_manifest(uuid, jsonb, text)`                                                                                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.engage_eve_emergency_off(bigint, text)`                                                                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_eve_release_control(text, bigint, text)`                                                                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.grant_eve_launch_permission(uuid, text, boolean, text)`                                                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_eve_launch_manifest(uuid, text, text, text)`                                                                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.activate_eve_launch_manifest(uuid, text, uuid, bigint, text)`                                                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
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
| `public.is_eve_launch_safe_text(text)`                                                                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_launch_value_ok(text, jsonb)`                                                                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.eve_launch_canonical(text, jsonb)`                                                                                                                   | INVOKER  | `postgres` (owner)                      |
| `private.eve_launch_manifest_check(jsonb, timestamptz)`                                                                                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb)`                                                                                                   | DEFINER  | `postgres` (owner), `service_role`      |
| `private.eve_launch_manifest_tenant(uuid)`                                                                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.try_lock_eve_launch_manifest(uuid,uuid)`                                                                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_budget_override_identity_used(uuid)`                                                                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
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

Migration `20270122010000_eve_launch_commands.sql` moves Eve's launch family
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
by its owner alone, and answers the hint `SESSION_EXPIRED` when the
operator's staff session there has ended. The watchdog and the retention run list due launches and
expired manifests with their organization and expire each through a worker
command anchored on the row. Every new function has an empty search path and
revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before
it grants.

The manifest command does not trust the server's evaluation:
`private.eve_launch_manifest_check(document, time)` checks the document
against the server's manifest schema (through `private.eve_launch_value_ok`),
computes its SHA-256 over the compact text the server hashes (through
`private.eve_launch_canonical`) and derives its readiness as the server's
evaluator does; the command refuses (`22023`) a document it does not accept
and a hash that is not the document's, and stores the derived evaluation and
status. Activation no longer takes the target from its caller: the server
records the target of the deployment it runs with
`public.attest_eve_launch_runtime`, executable by `service_role` alone, into
`private.eve_launch_runtime_attestations` (RLS forced, no grant), and the
activation command takes one wall-clock reading after it locks governance and
the manifest. It uses that instant for every freshness check and activation
timestamp. It spends that attestation once, within five minutes, for
the same organization, manifest and operator, requires its target to be the
manifest's, and evaluates the stored document again, so an evidence item
that has expired since stops it. `public.is_eve_launch_safe_text` is
replaced in place, with its marks, owner and grants kept, to refuse a compact
JSON web token too (the manifest check applies it to a runbook path as
well), and `tenant_guard` may now execute it (on a database
replayed with the hosted default privileges, `service_role` keeps the
EXECUTE it already held). `private.eve_launch_manifest_tenant` returns the owning organization’s UUID
or NULL when the manifest is absent. Expiry uses NULL to return `gone`.
`private.eve_budget_override_identity_used` returns a Boolean indicating
whether the grant identity exists in any organization. Expiry serializes with category holds and uses
`private.try_lock_eve_launch_manifest(uuid,uuid)` to lock only the current tenant’s
row. A busy manifest stays eligible for the next sweep while other rows proceed.
The budget emergency grant settles an identity already
used before it checks the scope and the limits.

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
