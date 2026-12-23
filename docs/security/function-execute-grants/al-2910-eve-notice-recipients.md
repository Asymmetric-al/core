## AL-2910: Eve's notices go only to an operator who administers the organization

| Function                                                        | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.eve_notification_recipient_eligible(uuid, uuid)`       | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `public.validate_eve_notification_recipient()`                  | DEFINER  | `postgres` (owner)                     |
| `tenant_guard.read_eve_notification_worker_context(uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `service_role` |

`20270277050000_al2910_eve_notice_recipients.sql` replaces three functions with
`CREATE OR REPLACE`, which keeps their owners and grants, and grants nothing
new. `private.eve_notification_recipient_eligible` also asks
`private.is_platform_operator`. The trigger asks it in place of its own copy of
the condition, and the worker's read answers it for the record's recipient
under the new key `recipient_eligible`, through the `EXECUTE` that
`tenant_guard` already held.
