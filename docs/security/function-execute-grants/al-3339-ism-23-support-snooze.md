## AL-3339 ISM-23 Support Hub snoozes and inbound replies

| Function                                                                                                                                                                | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.check_support_snooze()`                                                                                                                                        | INVOKER  | `postgres` (owner)                     |
| `tenant_guard.inbound_email_route_to_support_hub(uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamp with time zone)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270311200000_al3339_support_snooze.sql` checks wake times on conversation writes and reopens work on first admission of an inbound customer message. The existing worker command keeps its owner and grants. Its public wrapper is unchanged.
