## AL-1806 received mail that always comes to an end

| Function                                                                                                                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.check_support_mail_deadline()`                                                                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.keep_expired_support_mail_empty()`                                                                                                                | DEFINER  | `postgres` (owner)                      |
| `private.mail_sender_is_readable(text)`                                                                                                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_delivery_failed(uuid, uuid)`                                                                                                              | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_mail_places(timestamptz)`                                                                                                                 | INVOKER  | `postgres` (owner)                      |
| `private.support_place_inbound_mail(uuid, uuid)`                                                                                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_held_mail(uuid)`                                                                                                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_response_address(uuid, uuid)`                                                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.expire_support_mail(integer)`                                                                                                                      | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.support_mail_due(integer, uuid[])`                                                                                                                 | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.support_mail_page(integer, uuid[], timestamptz)`                                                                                                   | DEFINER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.inbound_email_route_to_support_hub(uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid)`                                                                                      | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.read_support_address_review(uuid, uuid)`                                                                                                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_forwarding_confirmation(uuid, uuid)`                                                                                            | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_mail_status(uuid, uuid[])`                                                                                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_take_inbound_mail(uuid, uuid)`                                                                                                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270357366858_al1806_mail_ends.sql` adds six private functions and the service command `public.support_mail_page`. It replaces the other functions with their existing owners and grants.

The worker enters through `tenant_guard.support_take_inbound_mail`. Placement, failure counting and recording an exhausted first dispatch run in the stored message’s organization. The deferred trigger checks the deadline on the delivery row. The late-write trigger reads custody for the same message and organization to prevent an outstanding fetch from restoring erased text or headers.

The schedule uses `public.support_mail_page` to record address and message turns across organizations. Its cursor carries only the start time of the scan. Older workers can still call `public.support_mail_due` for the array of messages. Cleanup also covers signed arrivals that never reached placement. It skips messages already in Support or in an open review. Both cleanup and the exhausted dispatch check the receiving evidence so that Reconnect and the older address keep the older routing rules.
