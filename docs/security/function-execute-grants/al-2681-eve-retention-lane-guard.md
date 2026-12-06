## Functions added, replaced or dropped by AL-2681 (the Eve retention run, the notification enqueue under the guard, and the notification lane's late items)

| Function                                                                                                 | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.expire_eve_audit_event(uuid, uuid)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.expire_eve_run_summary(uuid, uuid)`                                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.claim_eve_replay_artifact_expiry(uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.finalize_eve_replay_artifact_expiry(uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.ensure_eve_notification_channels(uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.enqueue_eve_notification_record(uuid, uuid, text, text, uuid, jsonb, text, text, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.expire_eve_audit_event(uuid)`                                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expire_eve_run_summary(uuid)`                                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.claim_eve_replay_artifact_expiry(uuid)`                                                          | INVOKER  | `postgres` (owner), `service_role`     |
| `public.release_eve_replay_artifact_deletion(uuid)`                                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.finalize_eve_replay_artifact_expiry(uuid)`                                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.ensure_eve_notification_channels(uuid)`                                                          | INVOKER  | `postgres` (owner), `service_role`     |
| `public.enqueue_eve_notification_record(uuid, text, text, uuid, jsonb, text, text, integer)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expired_eve_retention_records(integer)`                                                          | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expired_eve_replay_artifacts(integer)`                                                           | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expire_eve_unowned_retention_records(integer)`                                                   | DEFINER  | `postgres` (owner), `service_role`     |
| `private.derive_eve_run_summary_tenant()`                                                                | DEFINER  | `postgres` (owner)                     |
| `public.set_eve_retention_hold(uuid, uuid, text, text, text, text, text)`                                | DEFINER  | `postgres` (owner), `service_role`     |
| `public.claim_eve_replay_artifact_expiry(integer)`                                                       | DEFINER  | none (dropped)                         |
| `public.begin_eve_replay_artifact_deletion(uuid)`                                                        | DEFINER  | none (dropped)                         |
| `public.finalize_eve_replay_artifact_expiry(uuid[])`                                                     | DEFINER  | none (dropped)                         |
| `public.expire_eve_retention_records(integer)`                                                           | DEFINER  | none (dropped)                         |
| `tenant_guard.claim_eve_notification_record(uuid, uuid, integer)`                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.expire_eve_notification_record(uuid, uuid)`                                                | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.complete_eve_notification_attempt(uuid, uuid, uuid, text, text, text, text, integer)`      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.consult_eve_runtime_budget_policy(text, text, uuid, uuid, text, text, uuid)`                     | DEFINER  | `postgres` (owner), `service_role`     |
| `public.due_eve_notification_records(integer)`                                                           | INVOKER  | `postgres` (owner), `service_role`     |

`20261223010000_eve_retention_lane_guard.sql` moves the Eve retention run's
record step and artifact step under the tenant guard's worker entry points.
`public.release_eve_replay_artifact_deletion(uuid)` keeps its signature: the
postgres-owned definer is dropped and an invoker wrapper of the same name takes
its place. Each guard command enters the stored row's organization, re-reads
the row under the guard's policy with `SKIP LOCKED`, and refuses a row that is
absent or of another organization alike; a row another transaction holds is
answered busy. The record commands take the transaction mutex that a category
hold takes, waiting at most two seconds. Each wrapper takes the row alone,
reads its organization once and forwards, and answers `unknown_anchor` when
there is no such row. The two lists take `public.money_due_work`'s security
mode and grants, return anchors and take organizations in turn.
`public.expire_eve_unowned_retention_records` is a `postgres`-owned definer for
`service_role` alone: a row of no organization can be served under no guard
policy. `private.derive_eve_run_summary_tenant()` is the trigger function that
gives a run summary its initiator's organization; no role executes it.
`public.set_eve_retention_hold` is replaced with its signature, owner, security
mode and grants kept and an empty search path in place of `public, pg_temp`: a
run-summary hold finds the summary through the summary's own organization, not
its initiator's profile.

`20261223020000_eve_notification_enqueue_guard.sql` moves the notification
enqueue under the guard, anchored on the stored finding: the two commands take
the finding and no organization. Both migrations revoke `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting.

`20261223030000_notification_lane_late_items.sql` replaces three notification
commands of `20261218020150` with `CREATE OR REPLACE`: their signatures,
`tenant_guard` owner, `SECURITY DEFINER` mode, empty search path and grants
(`service_role` alone) do not change. The claim answers a record another
transaction holds as busy at once; the direct expiry refuses an absent or
foreign record with 42501 also when its lock wait runs out; a completion
reported as `retryable_failed` is always due after the database's clock.

`20261223040000_eve_notification_budget_wait.sql` replaces two functions with
the same signatures, owners, security modes and grants, revoking `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting
`service_role` again. `public.consult_eve_runtime_budget_policy` gets an empty
search path in place of `public, pg_temp` and answers `retryAfterSeconds` when
it pauses for `budget_exhausted`; `public.due_eve_notification_records` orders
each organization's due records by severity first.

The service key gains no table grant and loses `INSERT`, `UPDATE` and `DELETE`
on `public.eve_notification_records`; it keeps `SELECT` there. Through
privileges it already held, the wrappers and lists read: on
`public.eve_audit_events` and `public.eve_run_summaries`, `id`, `tenant_id`,
`retention_category` and `expires_at`; on `public.eve_replay_artifacts`, `id`,
`tenant_id`, `category`, `status`, `expires_at` and `deletion_started_at`; on
`public.eve_retention_holds`, `tenant_id`, `status`, `scope_type` and
`target_id`; on `public.eve_engineering_findings`, `id` and `tenant_id`;
and, for `public.expired_eve_retention_records`, `audit_id` on
`public.eve_launch_manifests` and `public.eve_launch_reviews`, and
`activation_audit_id` and `close_audit_id` on `public.eve_launch_records`.
`tenant_guard` gains the column grants and the `tenant_guard_isolation`
policies listed in `docs/security/tenant-guard.md`.
