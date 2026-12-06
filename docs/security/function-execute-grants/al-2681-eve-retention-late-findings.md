## Functions added, replaced or dropped by AL-2681 (the Eve retention lane's late findings)

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.derive_eve_run_summary_tenant()`                                                                | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.claim_eve_replay_artifact_expiry(uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid, timestamptz)`                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.finalize_eve_replay_artifact_expiry(uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.ensure_eve_notification_channels(uuid, uuid)`                                              | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.enqueue_eve_notification_record(uuid, uuid, text, text, uuid, jsonb, text, text, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.set_eve_retention_hold(uuid, text, text, text, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.release_eve_replay_artifact_deletion(uuid, timestamptz)`                                         | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid)`                                          | DEFINER  | none (dropped)                          |
| `public.release_eve_replay_artifact_deletion(uuid)`                                                      | INVOKER  | none (dropped)                          |

`20261225015000_eve_retention_late_findings.sql` replaces six functions with
`CREATE OR REPLACE`, keeping their signatures, owners, security modes, empty
search paths, grants and marks (`VOLATILE`, `PARALLEL UNSAFE`), each restated:
the trigger function that gives a run summary its organization (an active hold
of that organization now keeps it there, and a summary that has one never goes
to none), the artifact claim (its answer also holds the start it wrote, and
whether it took over an earlier attempt's start), the hold writer (a hold on an
artifact, or on a category over it, is refused while the artifact holds any
deletion start, with no takeover after fifteen minutes), the
finalize (it answers `held` for an artifact a hold covers), and the two enqueue
commands (each re-reads its finding `FOR NO KEY UPDATE` before it writes). It
drops the two release functions and creates them again with the claim's start
as a new last argument, `DEFAULT NULL` on the `public` wrapper, so a release
clears only the start its own claim wrote; each revokes `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting `service_role`
again. No role gains or loses EXECUTE on a function that stays; the guard gains
`UPDATE (updated_at)` on `public.eve_engineering_findings`, which the lock
needs, as `docs/security/tenant-guard.md` records.
