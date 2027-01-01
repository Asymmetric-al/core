## AL-1806 reply destinations

### A mailbox outside Asym, and a public address whose mail arrives in Asym

| Function                                                                         | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.close_reply_check_copy()`                                               | DEFINER  | `postgres` (owner)                      |
| `private.hide_reply_mailbox_code()`                                              | INVOKER  | `postgres` (owner)                      |
| `private.hold_reply_manager(tenant_guard.command_context)`                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.hold_reply_route_receiving(uuid)`                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.keep_reply_check_message_id(public.email_send_logs, text)`              | INVOKER  | `postgres` (owner)                      |
| `private.mail_reply_check_match(uuid, uuid)`                                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_reply_destination_state(uuid, text, text, uuid, integer)`          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_reply_proof_current(uuid, uuid)`                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_source_reply_mailbox_check(uuid, uuid, uuid)`                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_source_reply_route_check(uuid, uuid, uuid)`                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_address_is_canonical(text)`                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_address_key(text)`                                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_check_mail(uuid, text)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_check_mail_is_unnamed(uuid, text, uuid)`                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_mailbox_problem(uuid, text)`                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_mailbox_proof(uuid, uuid, uuid)`                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_mailbox_proof_problem(private.reply_destination_revisions, text)` | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_mailbox_signals(uuid, uuid, text)`                                | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_mailbox_wait(uuid, uuid, text)`                                   | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_manager_is_live(uuid, uuid)`                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_is_set_up(private.reply_route_checks)`                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_problem(private.reply_route_checks, boolean)`               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_receiving(uuid)`                                            | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_setup(uuid, uuid)`                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_unmet(private.reply_route_checks)`                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.reply_route_wait(uuid, uuid, text, uuid)`                               | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `public.accept_reply_route_check(uuid, uuid, uuid, uuid)`                        | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.confirm_reply_mailbox_check(uuid, uuid)`                                 | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb)`               | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.issue_reply_route_check(uuid, uuid, jsonb)`                              | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.read_reply_mailboxes(uuid)`                                              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.read_reply_route_check(uuid, uuid)`                                      | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.request_reply_mailbox_check(uuid, uuid, text, text)`                     | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.request_reply_route_check(uuid, uuid, uuid, integer, uuid)`              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.try_reply_mailbox_code(uuid, uuid, uuid, jsonb)`                         | INVOKER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.accept_reply_route_check(uuid, uuid, uuid, uuid)`                  | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.confirm_reply_mailbox_check(uuid, uuid)`                           | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb)`         | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.issue_reply_route_check(uuid, uuid, jsonb)`                        | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.read_reply_mailboxes(uuid)`                                        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.read_reply_route_check(uuid, uuid)`                                | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.request_reply_mailbox_check(uuid, uuid, text, text)`               | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid)`        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.try_reply_mailbox_code(uuid, uuid, uuid, jsonb)`                   | DEFINER  | `service_role`, `tenant_guard` (owner)  |

Migration `20270357366825_al1806_reply_mailboxes.sql` adds the functions for a mailbox outside Asym, `private.reply_check_mail`, which says what became of the mail of either check, and the view `tenant_guard.reply_mailbox_check_anchors` with `SELECT` for `service_role`. The three commands for `authenticated` need `system_messages.reply.manage` and a tenant administrator. The two that change something also need a password that was confirmed in the last minutes, and none of the three takes, compares or returns a code. The two for `service_role` do that. They read the organization from the stored check; the organization that their caller expects only filters, so a check of another organization answers like one that is not there. `private.reply_mailbox_wait` and `private.reply_mailbox_signals` count over all organizations, answer only for the organization entered, and return no number. Nobody needs EXECUTE on the two trigger functions.

It also replaces the bodies of `authz.assignment_capabilities(uuid)`, to add `system_messages.reply.manage`, and of `private.frozen_mail_state(uuid, text, uuid, uuid)`, `private.mail_open_frozen(uuid, jsonb, jsonb)`, `private.record_mail_communication()`, `public.mail_delivery_apply_event(jsonb)` and `tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)`, for the mail purposes `reply_mailbox_check` and `reply_route_check`. Each is extended from the definition in the database. Their signatures, marks, owners and grants stay the same.

Migration `20270357366827_al1806_reply_route_checks.sql` adds the functions for a public address: those with `reply_route` in their name, and `private.mail_reply_check_match`, `private.mail_reply_destination_state`, `private.mail_reply_proof_current`, `private.reply_check_mail_is_unnamed` and `private.reply_mailbox_proof`. It also adds the view `tenant_guard.reply_route_check_anchors` with `SELECT` for `service_role`. The three commands for `authenticated` ask for the same as those above: `system_messages.reply.manage`, a tenant administrator and, for the two that change something, a password that was confirmed in the last minutes. The one for `service_role` stores the finished test message of a check that such a person asked for, and reads the organization from the stored check. `private.reply_route_wait` counts over all organizations, answers only for the organization entered, and returns a time and no number.

`private.mail_reply_destination_state`, `private.mail_reply_proof_current` and `private.mail_reply_check_match` are for the commands of other parts of Support: the setup of a public address asks the first two what is proved, and the processing of incoming mail asks the last one whether a message belongs to a check. No person and no `service_role` caller can execute them. `private.reply_route_setup`, `private.reply_route_is_set_up`, `private.reply_route_receiving` and `private.hold_reply_route_receiving` ask the owners of the setup and of the receiving connection. While one of those is not installed, nothing is ready and no message counts.
