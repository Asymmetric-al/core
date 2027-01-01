## AL-1806 setting up the email address of a Support inbox

| Function                                                                                           | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.forget_sealed_support_mail()`                                                             | DEFINER  | `postgres` (owner)                      |
| `private.free_support_address_reviews()`                                                           | INVOKER  | `postgres` (owner)                      |
| `private.hold_support_settings(tenant_guard.command_context)`                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.keep_live_support_address()`                                                              | DEFINER  | `postgres` (owner)                      |
| `private.support_address_asked(uuid, uuid, jsonb)`                                                 | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_conflict(uuid, uuid, text, text)`                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_forwards(uuid, text, text)`                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_generation(uuid, uuid)`                                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_goes_to(uuid, text)`                                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_inbox(uuid, text)`                                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_is_canonical(text)`                                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_plan(private.support_address_setups, text)`                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_proof(uuid, text, text, uuid, integer)`                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_reserved(uuid, text)`                                                     | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_setup_list(uuid, uuid)`                                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_signs_in(uuid, text)`                                                     | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_target(uuid, text)`                                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_address_unmet(private.support_address_setups)`                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_default_sender(uuid)`                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_held_mail(uuid)`                                                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_kept_address(private.support_address_mail)`                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_mail_check(uuid, uuid)`                                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_mail_evidence(uuid, uuid)`                                                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_mail_repeats(public.email_inbound_messages, text)`                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_message_was_released()`                                                           | DEFINER  | `postgres` (owner)                      |
| `private.support_older_addresses(uuid)`                                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_older_mail(private.support_address_setups, timestamptz)`                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_older_mail_inboxes(uuid, text[], timestamptz, text[])`                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_owns_address(uuid, text)`                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_receiving_domains(uuid)`                                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_reserved_addresses(uuid)`                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_route_proof_problem(uuid, uuid, text)`                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.activate_support_address_setup(uuid, uuid, uuid, integer)`                                 | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.cancel_support_address_setup(uuid, uuid, uuid, integer)`                                   | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.expire_support_mail(integer)`                                                              | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)`                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_address_review(uuid, uuid)`                                                   | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_address_setup(uuid, uuid)`                                                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_address_setups(uuid)`                                                         | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_forwarding_confirmation(uuid, uuid)`                                          | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_held_mail(uuid)`                                                              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_support_mail_status(uuid, uuid[])`                                                    | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.register_support_address_setup(uuid, uuid, uuid, integer, text)`                           | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text)`       | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.support_mail_due(integer, uuid[])`                                                         | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.support_take_inbound_mail(uuid, uuid)`                                                     | INVOKER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.activate_support_address_setup(uuid, uuid, uuid, integer)`                           | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.cancel_support_address_setup(uuid, uuid, uuid, integer)`                             | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)`          | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_address_review(uuid, uuid)`                                             | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_address_setup(uuid, uuid)`                                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_address_setups(uuid)`                                                   | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_forwarding_confirmation(uuid, uuid)`                                    | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_held_mail(uuid)`                                                        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_support_mail_status(uuid, uuid[])`                                              | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.register_support_address_setup(uuid, uuid, uuid, integer, text)`                     | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_take_inbound_mail(uuid, uuid)`                                               | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270357366828_al1806_support_address_setup.sql` adds the draft and its three commands. `20270357366829_al1806_support_address_registration.sql` adds reading one setup, registering its address, and the answers for the other owners of the mail path. The commands check that the caller is live staff of the organization entered. Reading tells anybody but a tenant administrator only that they may not set up an address. Saving, registering and canceling check the administrator's right again under the lock and refuse everybody else.

`private.support_address_reserved` takes the place of the first definition in `20270357366820`, with the same owner and grants. It runs as its owner because a trigger on the older routes asks it for writers outside a command. It answers yes or no for the organization in its argument and names nothing. `private.support_reserved_addresses` has the rule behind it and lists the addresses for the guard's own commands.

`20270357366830_al1806_support_address_custody.sql` keeps the mail that has no certain place yet. `support_take_inbound_mail` is the worker's one decision about a message, in the organization of its stored row. `support_mail_due` and `expire_support_mail` serve the mail schedule across organizations: the first returns only the IDs of the organization and the message, the second removes the words of mail kept for 14 days. `read_support_held_mail` answers a tenant administrator with addresses, reasons, counts and times. `read_support_mail_status` tells any staff member which of the messages they name are kept, as a state and a reason code. Neither shows a sender or a word of a message. `read_support_forwarding_confirmation` shows a tenant administrator the code in Google's own message about the forwarding to their setup, while the setup is open or live. It reads the code from the kept message each time, and only while the sender is proved to be Google and the message names exactly the public address. It shows no link, and of another mailbox only the first letter and the domain.

`private.support_address_signs_in` in `20270357366828` runs as its owner, because the guard may not read logins. It answers yes or no for one address, and only about people with access to the organization that the transaction entered (42501 for any other). So no answer tells whether somebody else has an account. The commands that save, register and activate an address ask it.

Two trigger functions run as their owner, because other owners' commands fire them. `private.support_message_was_released` refuses a Support message or an open review for kept mail. `private.forget_sealed_support_mail` removes the record of mail that is closed for Support. Nobody may call a trigger function.

`20270357366831_al1806_support_address_activation.sql` makes an address live. `activate_support_address_setup` checks every condition again under the locks, gives the inbox its address and its sender when it had none, and answers with everything that is still missing. It names no secret: a proof is a state and a reason code. The guard may change the address and the sender of an inbox of the organization entered, and nothing else of it. The trigger function `private.keep_live_support_address` runs as its owner, because it looks for a live setup for every writer, and refuses to change the address of an inbox while it is live. `private.support_return_address`, `private.support_response_address` and `private.support_reply_target` get new bodies with the same owners and grants (`al-1743-support-reply.md`).

In the same migration `read_support_address_review` shows a tenant administrator the sender, who covers the inbox, and how much mail waits for the address, as counts and times without a sender or a word. `let_in_older_support_mail` lets in the mail that this review counted: what already waited for a person at the time the review names, arrived the older way and names the public address of this live setup. Mail that names several such addresses counts at each and goes to the first that lets it in. It refuses when that number has changed or the address isn't ready, and records who let in how many until when. It stores both times; the mail schedule delivers. Both answer only for the organization entered.
