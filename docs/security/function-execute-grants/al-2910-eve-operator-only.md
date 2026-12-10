## Functions added or replaced by AL-2910 (eve operator-only close-out, ADR-0241)

| Function                                                                                                                                                       | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.begin_eve_operator_command(uuid)`                                                                                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `authz.caller_is_verified_operator()`                                                                                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                                                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_launch_operator_profile(uuid, uuid)`                                                                                                              | DEFINER  | `postgres` (owner)                      |
| `public.set_eve_release_safety_control(uuid, text, bigint, text, uuid, text, uuid, text, text, text)`                                                          | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.abandon_eve_replay_artifact(uuid, uuid)`                                                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.activate_eve_model_policy_for_session(uuid, uuid, uuid, uuid)`                                                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.append_eve_audit_event_for_session(uuid, jsonb)`                                                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.append_eve_shared_context_claim_for_session(uuid, jsonb, jsonb)`                                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_eve_budget_emergency_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_eve_model_budget_override_for_session(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.assert_eve_session_ownership_for_session(uuid, text)`                                                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.claim_eve_session_ownership_for_session(uuid, text, text)`                                                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.clear_eve_retention_hold(uuid, uuid, text)`                                                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.complete_eve_replay_artifact(uuid, uuid, text, bigint, text)`                                                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.consult_eve_policy_for_session(uuid, text, text, uuid, uuid, uuid)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.consult_eve_runtime_budget_for_session(uuid, text, text, uuid, uuid, text)`                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_eve_admin_memory_entry(uuid, text, text, text, text, text, uuid)`                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_eve_launch_manifest(uuid, uuid, jsonb, text)`                                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_eve_model_policy_draft_for_session(uuid, jsonb, text, uuid)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_eve_policy_approval_for_session(uuid, uuid, boolean, text, uuid)`                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.delete_eve_admin_memory_entry(uuid, uuid, bigint, uuid)`                                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.engage_eve_emergency_off(uuid, bigint, text)`                                                                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.evaluate_eve_model_policy_draft_for_session(uuid, uuid, text, text, jsonb, uuid)`                                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.prepare_eve_replay_artifact(uuid, uuid, text, text)`                                                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_eve_approval_policy_catalog_for_session(uuid)`                                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_eve_governance_snapshot_for_session(uuid)`                                                                                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_eve_model_policy_by_id(uuid, uuid)`                                                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_eve_model_policy_catalog(uuid, integer)`                                                                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_eve_retention_categories_for_session(uuid)`                                                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_eve_governance_decision_for_session(uuid, jsonb)`                                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_eve_policy_approval_for_session(uuid, text, text, uuid)`                                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.resolve_eve_shared_context_conflict_for_session(uuid, jsonb)`                                                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.rollback_eve_model_policy_for_session(uuid, uuid, uuid)`                                                                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_admin_memory_auto_save_setting(uuid, text, boolean, uuid)`                                                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_notification_channel(uuid, text, boolean, boolean, text, boolean, uuid)`                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_notification_recipient(uuid, uuid, boolean, boolean, uuid)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_retention_hold(uuid, text, text, text, text)`                                                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.update_eve_admin_memory_entry(uuid, uuid, bigint, text, text, text, uuid)`                                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270145010000_al2910_eve_operator_only.sql` adds two functions and
replaces 36 whole, restating every mark. `tenant_guard.begin_eve_operator_command(uuid)`
is the opening of every Eve human command: a `postgres`-owned invoker that only
the guard may execute. It runs `tenant_guard.begin_human_command` for the
organization with no capability, refuses (`42501`, `platform: ...`) a caller
who is not signed in, is not on the operator list or whose session is not
aal2, and then refuses (`42501`) unless the selected row is a staff row with
the administrator flag. `authz.caller_is_verified_operator()` is the row
predicate of the 29 `eve_admin_select` policies: a `postgres`-owned definer
that only `authenticated` may execute, answering whether the signed-in caller
is on the operator list with an aal2 session. `anon`, `authenticated`,
`service_role` and `PUBLIC` are revoked by name before each grant.

The 34 `tenant_guard` Eve commands and reads change only their first statement,
from `begin_human_command(p_tenant_id, 'eve.manage')` to
`begin_eve_operator_command(p_tenant_id)`, and keep their grants.
`authz.assignment_capabilities(uuid)` loses the row that gave
`tenant_administration` `eve.manage`, so no bundle holds it, and
`private.eve_launch_operator_profile(uuid, uuid)` asks for the administrator
flag that `eve.manage` stood for; both keep their grants.
