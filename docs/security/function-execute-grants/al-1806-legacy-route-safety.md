## AL-1806 legacy saved Support routes never move mail by surprise

| Function                                                                                          | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.check_support_route_change(uuid, uuid, text, boolean)`                                   | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.lock_support_settings(uuid, boolean)`                                                    | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.support_address_reserved(uuid, text)`                                                    | DEFINER  | `tenant_guard`, `postgres` (owner)     |
| `private.support_named_addresses(text[])`                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.support_route_address_is_free()`                                                         | DEFINER  | `postgres` (owner)                     |
| `private.support_route_holders(uuid, text, text)`                                                 | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.support_route_matches(uuid, text[])`                                                     | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `private.support_route_settles(public.support_inbound_routes, text[])`                            | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `public.support_resume_route_reviews(uuid, uuid, bigint, integer)`                                | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.continue_by_saved_route(uuid, uuid)`                                                | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid)`                  | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.save_route_for_mail(tenant_guard.command_context, uuid, text, text, text, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.support_resume_route_reviews(uuid, uuid, bigint, integer)`                          | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357366820_al1806_legacy_route_safety.sql` adds them. It also adds one call each to `tenant_guard.support_save_inbound_route_and_resume(uuid, uuid, text, text, text, boolean)`, `tenant_guard.support_update_inbound_route(uuid, uuid, text, boolean)` and `tenant_guard.inbound_email_ensure_routing_review(uuid, uuid, text, text[])`. The signatures, marks, owners and grants of these three stay the same. The first one checks its caller and then hands over to `tenant_guard.save_route_for_mail`, which runs with the guard's rights. Its older text, which moves routes, stays only for the migrations that change it and does not run any more.

The worker command `support_resume_route_reviews` acts only for the live lease of its chunk, in an active organization. It takes the route from the stored request and lets go only the mail that this route settles at that moment. `private.support_address_reserved` runs as its owner because the guided address setup keeps its records where the guard cannot read them; it answers yes or no. The trigger function `private.support_route_address_is_free` runs as its owner, so that no writer of a route can pass by it.
