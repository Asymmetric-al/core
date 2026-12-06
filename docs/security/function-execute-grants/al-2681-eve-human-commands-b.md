## Functions added, replaced or dropped by AL-2681 (the Eve human commands, pull request B)

| Function                                                                                       | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.set_eve_notification_channel(uuid, text, boolean, boolean, text, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_notification_recipient(uuid, uuid, boolean, boolean, uuid)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_eve_notification_channel(text, boolean, boolean, text, boolean, uuid)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_eve_notification_recipient(uuid, boolean, boolean, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.eve_governance_version()`                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_notification_recipient_eligible(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.complete_eve_replay_artifact(uuid, uuid, text, bigint, text)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.abandon_eve_replay_artifact(uuid, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20261224020000_eve_notification_settings_commands.sql` makes saving
an Eve notification channel or recipient a human command under `eve.manage`.
Each guard command opens with `tenant_guard.begin_human_command`, then refuses
a caller who is not on the platform operator list or whose session has one
factor; each public wrapper is a `postgres`-owned invoker that passes
`authz.request_tenant_id()` and takes no organization or actor. `anon`,
`authenticated` and `service_role` are revoked by name before `authenticated`
is granted. `private.eve_governance_version` answers the governance state's
version and `private.eve_notification_recipient_eligible` whether a profile is
a live administrator of the organization with an email, for the guard alone.

The service key keeps only what a caller that remains needs, on a database
with the hosted default privileges too: every privilege is revoked, then what
stays is granted. It holds `SELECT` alone on
`public.eve_notification_channel_configs` and
`public.eve_notification_recipient_configs`. Its readers that remain are the
Mission Control page (`packages/api/src/eve/notifications/store.ts`), the
notification lane's list `public.due_eve_notification_records(integer)`, and
the delivery sweep, which loads the channels at
`packages/eve-runtime/src/notifications/sweep.ts:68` and `:97`. The one
writer of the channels it may still execute,
`public.ensure_eve_notification_channels(uuid)` (`20261223020000`), stays: it
takes a finding, acts in the finding's organization, and only inserts the
missing rows, which are off and paused. On
`public.eve_run_summaries` it keeps `SELECT`, `INSERT` and `UPDATE` (the
governance decisions' upsert and the Eve settings' list of recent runs,
`packages/api/src/eve/governance/store.ts`) and loses `DELETE`, which no
caller uses: the retention run deletes run summaries through
`public.expire_eve_unowned_retention_records` (a definer) and the guard
command `expire_eve_run_summary`. `tenant_guard` gains the column grants
listed in `docs/security/tenant-guard.md`.

The same migration replaces in place, with owner, signature and grants kept,
two retention commands of `20261224010000` (its lines 406-511), so that an
abandon never leaves a file that no retention run will remove.
`tenant_guard.abandon_eve_replay_artifact` no longer deletes the pending row:
it brings the row's expiry to now and records the abandon, and the next
retention run removes the file the upload may have left and marks the row
expired. `tenant_guard.complete_eve_replay_artifact` and the abandon act only
on a pending row whose expiry has not come, so an abandoned artifact can be
neither completed nor abandoned again; a hold still refuses the abandon.
`tenant_guard` gains `UPDATE` of `expires_at` on `public.eve_replay_artifacts`
and loses the `DELETE` there that only the replaced abandon used.

Migration `20261224030000_eve_monitor_decision_organization.sql` replaces the
trigger function `private.derive_eve_run_summary_tenant()` with its owner,
security and grants unchanged: no role may execute it.
