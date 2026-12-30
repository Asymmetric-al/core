## AL-3702 work on one provider message no longer reads all of them

| Function                                                                                          | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.decide_provider_message(tenant_guard.command_context, uuid, integer, text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.deferred_payment_task(uuid, uuid, uuid, text)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.finish_message_tasks(uuid, uuid, uuid, text)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.payment_known_to_core(uuid, text, boolean, text, text)`                                  | INVOKER  | `postgres` (owner)                     |
| `private.retry_identified_refunds()`                                                              | DEFINER  | `postgres` (owner)                     |
| `private.unposted_refund_cash(uuid, uuid, text, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reduce_deferred_dispute(uuid, uuid, integer)`                                       | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reduce_deferred_refund(uuid, uuid, integer)`                                        | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357366700_al3702_provider_message_reads.sql` changes only how these functions find rows. Each keeps its signature, owner, mode, grants, search path and answers. It adds no function.

`20270357366591` (AL-2671) already finds the messages of one payment, and in most places those of a task, by an index. This migration does the same in the places that remained. The two reducers and `private.finish_message_tasks` work out the IDs that a task links to and find those messages by their key. The open refund and dispute messages of one gift or one payment are found with the conditions of `stripe_connect_events_open_refund_dispute_idx`. `private.payment_known_to_core` asks one question for each of its two indexes.
