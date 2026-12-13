## AL-2681 WP8c staff money commands and contributions summary

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.queue_receipt_resend(tenant_guard.command_context, uuid, uuid, uuid, text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.staff_contributions_summary()`                                                            | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270175010000_al2681_staff_money_commands.sql` adds the single and bulk staff receipt resend commands, the 6-argument staged-gift donor relink overload that atomically records `public.contribution_corrections` (leaving the 5-argument overload intact for rolling deploys), the shared `tenant_guard`-only `private.queue_receipt_resend` helper, and the tenant-scoped `public.staff_contributions_summary()` invoker reader (leaving `public.admin_contributions_summary(uuid)` intact for rolling deploys). Every function revokes `PUBLIC`, `anon`, `authenticated`, and `service_role` by name before granting `EXECUTE` to its exact lane alone.
