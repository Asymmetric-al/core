## AL-1835 an inbox without an address, and a recorded request

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.keep_request_without_mail()`                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.recorded_request_has_no_mail()`                                                                 | INVOKER  | `postgres` (owner)                      |
| `private.support_route_needs_address()`                                                                  | INVOKER  | `postgres` (owner)                      |
| `public.create_support_inbox(uuid, uuid, text, uuid[])`                                                  | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)`       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.create_support_inbox(uuid, uuid, text, uuid[])`                                            | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357366805_al1835_recorded_requests.sql` adds them. Both commands check that the caller is live staff of the organization entered. Only a tenant administrator may add an inbox. Only an active Support agent may record a request. Nobody calls the three trigger functions. The guard gets INSERT on `tenant_id`, `id` and `name` of `public.support_inboxes`, for the organization entered. `tenant_guard.sealed_care_intake` keeps its grants and also answers how a recorded request was made.
