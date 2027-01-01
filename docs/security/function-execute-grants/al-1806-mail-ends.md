## AL-1806 received mail that always comes to an end

| Function                                                                                                                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.check_support_mail_deadline()`                                                                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.mail_sender_is_readable(text)`                                                                                                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_delivery_failed(uuid, uuid)`                                                                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_mail_places()`                                                                                                                            | INVOKER  | `postgres` (owner)                      |
| `private.support_place_inbound_mail(uuid, uuid)`                                                                                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_held_mail(uuid)`                                                                                                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_response_address(uuid, uuid)`                                                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.expire_support_mail(integer)`                                                                                                                      | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.support_mail_due(integer, uuid[])`                                                                                                                 | DEFINER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.inbound_email_route_to_support_hub(uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.read_support_address_review(uuid, uuid)`                                                                                                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_forwarding_confirmation(uuid, uuid)`                                                                                            | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_mail_status(uuid, uuid[])`                                                                                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_take_inbound_mail(uuid, uuid)`                                                                                                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270357366845_al1806_mail_ends.sql` adds the first five functions and replaces the rest with their existing owners and grants.

The worker enters through `tenant_guard.support_take_inbound_mail`. Placement and failure counting run in the stored message’s organization. The deferred trigger checks the deadline on the delivery row without reading another table. Only the schedule’s `public.support_mail_due` calls `private.support_mail_places` to record address turns across organizations. Cleanup needs no address lookup.
