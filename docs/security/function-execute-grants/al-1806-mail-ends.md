## AL-1806 received mail that always comes to an end

| Function                                              | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------- | -------- | ---------------------------------- |
| `private.mail_sender_is_readable(text)`               | INVOKER  | `tenant_guard`, `postgres` (owner) |
| `private.support_delivery_failed(uuid, uuid)`         | INVOKER  | `tenant_guard`, `postgres` (owner) |
| `private.support_mail_places()`                       | INVOKER  | `postgres` (owner)                 |
| `tenant_guard.support_place_inbound_mail(uuid, uuid)` | DEFINER  | `tenant_guard` (owner)             |

Migration `20270357366845_al1806_mail_ends.sql` adds these. It replaces `tenant_guard.support_take_inbound_mail`, `tenant_guard.inbound_email_route_to_support_hub`, `private.support_response_address`, `public.support_mail_due` and `public.expire_support_mail`, each with the same owner and the same grantees as before.

`tenant_guard.support_take_inbound_mail` stays the worker's entry. It calls `tenant_guard.support_place_inbound_mail`, which nobody else may call, and counts a failure through `private.support_delivery_failed`. Both work in the organization of the stored message. `private.support_mail_places` reads the addresses of kept mail across organizations, so only `public.support_mail_due` and `public.expire_support_mail` may ask it.
