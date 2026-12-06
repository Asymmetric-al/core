## Functions added or dropped by AL-2681 (the Eve human commands, pull request B)

| Function                                                                                       | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.set_eve_notification_channel(uuid, text, boolean, boolean, text, boolean, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_eve_notification_recipient(uuid, uuid, boolean, boolean, uuid)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_eve_notification_channel(text, boolean, boolean, text, boolean, uuid)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_eve_notification_recipient(uuid, boolean, boolean, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.eve_governance_version()`                                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.eve_notification_recipient_eligible(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |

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

The service key loses `INSERT` and `UPDATE` on
`public.eve_notification_channel_configs` and
`public.eve_notification_recipient_configs` and keeps `SELECT` there.
`tenant_guard` gains the column grants listed in
`docs/security/tenant-guard.md`.

Migration `20261224030000_eve_monitor_decision_organization.sql` replaces the
trigger function `private.derive_eve_run_summary_tenant()` with its owner,
security and grants unchanged: no role may execute it.
