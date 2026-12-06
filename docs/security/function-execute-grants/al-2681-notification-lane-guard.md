## Functions added or dropped by AL-2681 (the notification lane under the guard)

| Function                                                                                            | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.claim_eve_notification_record(uuid, uuid, integer)`                                   | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.complete_eve_notification_attempt(uuid, uuid, uuid, text, text, text, text, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.defer_eve_notification_attempt(uuid, uuid, uuid, integer, text)`                      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.expire_eve_notification_record(uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.claim_eve_notification_record(uuid, integer)`                                               | INVOKER  | `postgres` (owner), `service_role`     |
| `public.complete_eve_notification_attempt(uuid, uuid, text, text, text, text, integer)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.defer_eve_notification_attempt(uuid, uuid, integer, text)`                                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expire_eve_notification_record(uuid)`                                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.due_eve_notification_records(integer)`                                                      | INVOKER  | `postgres` (owner), `service_role`     |
| `public.expired_eve_notification_records(integer)`                                                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.claim_due_eve_notification_records(uuid, timestamptz, integer, integer)`                    | DEFINER  | none (dropped)                         |
| `public.complete_eve_notification_attempt(uuid, uuid, uuid, text, text, text, text, timestamptz)`   | DEFINER  | none (dropped)                         |
| `public.defer_eve_notification_attempt(uuid, uuid, uuid, timestamptz, text)`                        | INVOKER  | none (dropped)                         |
| `public.expire_eve_notification_records(integer)`                                                   | DEFINER  | none (dropped)                         |

`20261218020150_notification_lane_guard.sql` moves the operator-notification
lane under the tenant guard's worker entry points. Each of the four guard
commands enters the notification record's organization first and re-reads the
record under the guard's policy with one row lock, refusing a record that is
absent or of another organization alike. The expiry first takes the transaction
mutex a category retention hold takes, waiting at most two seconds, and reads
its row without waiting on another transaction: a record another transaction
holds is answered busy. Completing and deferring take the next attempt as a
delay in whole seconds that the database adds to its own clock. Each wrapper
takes the record alone, reads its organization once and forwards, and answers
`unknown_anchor` when there is no such record. The two lists take
`public.money_due_work`'s security mode and grants and return `{id, tenant_id}`
anchors, taking organizations in turn. The four dropped functions were the
lane's former entry points: three `postgres`-owned definers that took the
organization from their caller, or none, and the deferral invoker. The
migration revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting.

The service key gains no table grant. Through privileges it already held, the
lists and the wrappers' one read use these columns and no other: on
`public.eve_notification_records`, `id`, `tenant_id`, `channel`, `status`,
`next_attempt_at`, `delivery_expires_at`, `lease_expires_at`, `created_at`,
`retention_category` and `retention_expires_at`; on
`public.eve_notification_channel_configs`, `tenant_id`, `channel`, `enabled`
and `paused`; on `public.eve_retention_holds`, `tenant_id`, `status`,
`scope_type` and `target_id`. `tenant_guard` gains the column grants and the
`tenant_guard_isolation` policies listed in `docs/security/tenant-guard.md`.
