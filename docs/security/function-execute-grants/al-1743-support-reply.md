## AL-1743 one prepared Support reply

| Function                                                                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.end_replies_before_handover(uuid, text)`                                                                                      | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.follow_sealed_reply()`                                                                                                        | DEFINER  | `postgres` (owner)                      |
| `private.follow_support_reply()`                                                                                                       | DEFINER  | `postgres` (owner)                      |
| `private.follow_support_reply_call()`                                                                                                  | DEFINER  | `postgres` (owner)                      |
| `private.hold_support_reply_author(uuid, uuid)`                                                                                        | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.keep_support_reply_id(public.email_send_logs, text)`                                                                          | INVOKER  | `postgres` (owner)                      |
| `private.mail_only_address(text)`                                                                                                      | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_return_address_proved(uuid, text)`                                                                                       | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_source_support_reply(uuid, uuid, uuid)`                                                                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.record_support_reply_mail(public.email_send_logs)`                                                                            | INVOKER  | `postgres` (owner)                      |
| `private.support_reply_answer(uuid, uuid)`                                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_reply_author(uuid, uuid)`                                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_reply_delivery_state(text, text)`                                                                                     | INVOKER  | `postgres` (owner)                      |
| `private.support_reply_ready(uuid, uuid, text, uuid, integer, text)`                                                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_reply_refused(text)`                                                                                                  | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_reply_target(uuid, text)`                                                                                             | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_response_address(uuid, uuid)`                                                                                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.support_return_address(uuid, text)`                                                                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `public.inbound_email_answered_inbox(uuid, uuid)`                                                                                      | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[])`       | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.inbound_email_record_reply_to(uuid, uuid, text[])`                                                                             | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb)`                                                            | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.support_prepare_reply(uuid, text, uuid, integer, text)`                                                                        | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.support_reply_desk(uuid, text)`                                                                                                | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.support_save_reply_draft(uuid, text, uuid, integer, text, integer, jsonb, boolean)`                                            | INVOKER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.inbound_email_answered_inbox(uuid, uuid)`                                                                                | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[])` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.inbound_email_record_reply_to(uuid, uuid, text[])`                                                                       | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb)`                                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_prepare_reply(uuid, text, uuid, integer, text)`                                                                  | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_reply_desk(uuid, text)`                                                                                          | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.support_save_reply_draft(uuid, text, uuid, integer, text, integer, jsonb, boolean)`                                      | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357366768_al1743_support_reply.sql` adds them. It also replaces the bodies of `private.record_mail_communication()`, `public.mail_delivery_apply_event(jsonb)`, `private.withdraw_sealed_mail(uuid, uuid)`, `private.open_care_senders(uuid)`, `tenant_guard.transfer_support_conversation(uuid, text)` and `tenant_guard.sealed_care_intake(uuid, uuid, integer)`. Their signatures, marks, owners and grants stay the same. The four commands for people check that the caller is an active agent of the organization entered, or, for `support_reply_desk`, a member of staff who can open Support Hub. Only the writer of a draft gets it back. The worker commands name a message already in the organization. One stores its Reply-To for mail without a dispatch. Another returns the inbox of the one conversation it answers, or `NULL`.

For mail with a dispatch, the worker records Reply-To and the body together after confirming under lock that the dispatch still owns the message. A superseded worker cannot change the reply address. The original signatures from `20270357366679` remain available during rollout and after rollback.
