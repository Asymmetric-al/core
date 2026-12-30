## AL-3702 Reconcile refund totals without a list

| Function                                                                                          | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.accounting_gift_changes_since(uuid, uuid, date)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.apply_refund_evidence(uuid, uuid, jsonb, uuid, text, jsonb)`                             | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.decide_provider_message(tenant_guard.command_context, uuid, integer, text, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.dispute_cash_margin(uuid, uuid, text, text, uuid, bigint)`                               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.ended_refund_totals(uuid, uuid)`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.finish_refund_totals(uuid, uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.follow_refund_totals()`                                                                  | INVOKER  | `postgres` (owner)                     |
| `private.gift_refund_answers(private.gift_refunds)`                                               | INVOKER  | `postgres` (owner)                     |
| `private.keep_refund_dates(uuid, uuid, uuid, jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.later_refund_totals(uuid, uuid)`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.message_told_earlier(uuid, uuid, uuid, jsonb)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.parked_work_page(uuid, timestamp with time zone, uuid, integer)`                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.posted_refund_observations(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.record_parked_refund_read(uuid, uuid, integer, jsonb)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refund_list_stands(uuid, uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refund_review_fields(jsonb, text[])`                                                     | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refund_total_explained(uuid, uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refund_total_fit(uuid, uuid, uuid)`                                                      | INVOKER  | `postgres` (owner)                     |
| `private.refund_total_known(uuid, uuid, uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refund_total_readings(uuid, uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.stopped_provider_message(uuid, uuid)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reduce_deferred_refund(uuid, uuid, integer)`                                        | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357366674_al3702_refund_totals.sql` lets Giving end a refund total of the payment provider that comes without its refunds. `private.refund_total_explained` is the rule: the refunds that count as paid by the second of the total add up to it exactly, or a later total of the same charge that is explained isn't lower. `tenant_guard.reduce_deferred_refund` asks it under its lock on the payment. A refund counts as paid by a total when a message called it paid by the second of the total. A message one second later also counts when the refund itself was made by then.

The trigger `follow_refund_totals` on `private.gift_refunds` runs with the rights of the writer. It ends the open totals of the gift that a refund explains now. The reducer does the same after each refund message it finishes. A failure, an earlier failure or a delayed success for a failed refund makes the trigger check ended totals for the entire payment. An older total can depend on a later one. A settled list stands on its own only if it is complete, its refund IDs are distinct and its successful amounts add up. Reopening a total preserves prior decisions in `public.parked_provider_resolutions`. Once it has handled replays, `private.decide_provider_message` rejects stale commands for ended totals before taking the gift lock. This lets the failure wait for the total and reopen it in the same transaction.

`private.ended_refund_totals` returns only the IDs of processed or ignored charge totals for one gift. It refuses a tenant other than the one entered. It runs as its owner to use the payment reference in `stripe_connect_events_ended_refund_totals` (20270357366579) under row security. It checks the full reference after the prefix, along with tenant, account and mode. The trigger checks the status and decision under the writer's rights before reopening anything.

`private.later_refund_totals` finds the later totals of one charge. It runs as its owner because row security keeps the comparison of the charge's ID out of the index `stripe_connect_events_reversal_messages_idx`, so that `tenant_guard` would read every message of the organization. It refuses an organization other than the one entered, and answers only the IDs of messages.

`private.refund_total_fit` supports manual review only. It requires one matching set of refunds, a common currency and a distinct combination of amount and state for each refund. It compares at most twelve eligible refunds. A local calendar day cannot reliably distinguish otherwise identical rows. The private references contribute to the change check and stay out of the response. Giving never uses this match to accept a total automatically.

`private.refund_review_fields` applies the same rule to the staff page and to the decision under lock. The person must be able to see both the amount and currency to settle a match. If visibility changes, the earlier offer expires. The function reads only its arguments. The page supplies its existing field list and the command checks the current one.

`private.gift_refund_answers` and `private.accounting_gift_changes_since` use the retained refund evidence for opening balances and subsequent changes. `private.dispute_cash_margin` and `private.posted_refund_observations` preserve the cash held for an earlier observation until the reducer accepts a complete replacement list. These four replacements preserve the existing signatures, owners and grants.

`private.stopped_provider_message`, `private.parked_work_page`, `private.apply_refund_evidence`, `private.decide_provider_message` and `tenant_guard.reduce_deferred_refund` are replaced. Each keeps its signature, owner, grants and search path. `private.apply_refund_evidence` now keeps the earliest message that called a refund paid. `private.message_told_earlier` compares two messages. `private.keep_refund_dates` stores earlier failure or cancellation evidence in `private.gift_refunds.earliest_failure_event_id`, including when a person settles a failure message as already recorded.

For duplicate successes, one message can give the creation time and another the charge. Both the reducer and staff settlement keep the earliest success and the direct success identifying the charge separately. A success already retained at upgrade participates in that comparison. Both facts inform the cash limit.

`private.gift_refunds.success_witness_ids` preserves direct success messages for up to two distinct charges and two distinct creation times per refund. Two values for either field establish a contradiction even if an earlier message later replaces the preferred success. The refund then cannot explain the total. If it had already done so, Giving checks the decision again. An omitted field does not contradict a known value.

`private.refund_list_stands` rechecks accepted lists before they can release cash held for earlier evidence. A later delivery can show that a listed success had already failed by the time of the list. In that case the older hold applies again. This check does not reverse a posting or change the list’s recorded processing history.

`private.record_parked_refund_read` keeps its signature and grants. The worker sends an explicit null when a refund has no charge ID. The database preserves the charge and creation time for each observed success from this worker. An absent charge key identifies a worker that discarded charge IDs. Neither its answers nor earlier stored reads can establish a match.

A complete read for the same payment can corroborate a previously posted refund that later failed when its direct success omitted the charge, the creation time, or both. This affects only the cash limit. Count the refund adopted by the operation alongside the other successes. Every refund in that read must have succeeded, the ID and amount must match, and the sum must equal the charge total.

A missing field leaves the other evidence in force. If the direct success names another charge or places the refund after the list was observed, the list cannot release the older hold, even when the list omits that field. A contradictory charge or creation date prevents the match even while the refund is still confirmed.

The previous reducer kept only the first failure to arrive. For refunds already failed at upgrade, `failure_tracked_from_start` stays false even if an earlier failure arrives later. That evidence can reopen a decision, but the refund cannot automatically explain a total. A person can check it with the provider. The new columns add no grants.

### Recovery

Use the rollback file only while this is the latest migration and workers, webhook deliveries and staff changes are stopped. The operator must be able to see all tenants. The rollback locks the three tables it checks and refuses to remove the rules if any refund record, refund event, held reservation or provider read exists. This includes records from before the upgrade. On refusal, keep the migration ledger row in place and repair forward. The earlier rules could make held funds available or revive an outdated decision.
