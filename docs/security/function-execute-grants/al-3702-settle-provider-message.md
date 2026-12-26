## AL-3702 a person settles a stopped refund or dispute message

| Function                                                                                          | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.check_settled_message(public.stripe_connect_events)`                                     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.decide_provider_message(tenant_guard.command_context, uuid, integer, text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.finish_dead_letter_task()`                                                               | INVOKER  | `postgres` (owner)                 |
| `private.finish_message_tasks(uuid, uuid, uuid, text)`                                            | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.payment_known_to_core(uuid, text, boolean, text, text)`                                  | INVOKER  | `postgres` (owner)                 |
| `private.provider_message_stopped(public.stripe_connect_events)`                                  | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.refund_message_cause(public.stripe_connect_events, uuid, jsonb)`                         | INVOKER  | `postgres` (owner)                 |
| `private.return_settled_messages()`                                                               | INVOKER  | `postgres` (owner)                 |
| `private.settled_final_message(uuid, text, boolean, text, timestamptz)`                           | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.stopped_provider_message(uuid, uuid)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.stopped_provider_messages(uuid, timestamptz, uuid, integer)`                             | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357365590_al3702_settle_provider_message.sql` lets staff who hold `contributions.use_provider_actions` act on a refund or dispute message of the payment provider that Giving stopped on. The list of parked payments shows the message, and `tenant_guard.resolve_parked_provider_work` takes a decision on it: try it again, say that it is the refund the gift already shows, or end it without a change to the gift. `tenant_guard` gains `UPDATE (stripe_refund_ids)` on `public.donations`, for the second one only.

`private.stopped_provider_message` runs as its owner because `tenant_guard` does not see gifts in the older format, and a payment of such a gift must not pass as one from outside Core. It refuses an organization other than the one the command entered. The list and the command both use its answer, so the command never accepts a decision the list would not offer. It answers what the message says, what Core holds of the same refund or dispute, and whether it may be ended. A message that says money left while Core does not hold it can't be ended.

A settled message stays checked against what comes later. The trigger `return_settled_messages` on `public.donations` gives a message settled as "outside Core" back to Giving in the transaction in which its payment gets a gift. `private.check_settled_message`, which `private.claim_deferred_event` asks first, ends an older message about a refund or dispute whose end a person settled, found by `private.settled_final_message`. The trigger `finish_dead_letter_task` on `public.stripe_connect_events` closes the task of a message Giving couldn't read once a new try records it. Both trigger functions run with the rights of the writer: `tenant_guard`, or `service_role` on `stripe_connect_events`.

`tenant_guard.resolve_parked_provider_work`, `private.parked_work_page`, `private.payment_event_cases_rules`, `private.claim_deferred_event`, `private.reviewed_open_dispute_events`, `private.unposted_refund_cash` and `private.retry_identified_refunds` are replaced. Each keeps its signature, owner, grants and search path.
