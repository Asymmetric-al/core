## Functions added by AL-3304 (Support Hub inbound routing failure and recovery)

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.inbound_email_record_routing_failure(uuid, uuid, uuid)`       | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.support_retry_inbound_routing(uuid, uuid, uuid)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270251010000_al3304_inbound_routing_failure.sql` binds the worker to the stored message and checks the dispatch within its tenant. The caller command locks a live assignment with `admin.dashboard.access` before queuing recovery. The companion rollback removes these four entry points and the staff column grant while retaining the marker and audit history.
