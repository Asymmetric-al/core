## AL-3702 disputes go into books that Asym keeps, step by step

| Function                                                                                           | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_dispute_fact_id(uuid, integer)`                                                | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_clearing(uuid, uuid, integer)`                                         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_taken(uuid, uuid, integer, jsonb)`                                     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_parts(uuid, uuid, jsonb, jsonb)`                                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_content(jsonb, jsonb, jsonb)`                                          | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_dispute_complete(private.accounting_posting_intents)`                          | INVOKER  | `postgres` (owner)                 |
| `private.native_dispute_intent_holds(private.accounting_posting_intents)`                          | INVOKER  | `postgres` (owner)                 |
| `private.accounting_refund_facts(uuid, uuid, date, timestamptz, uuid[], uuid, uuid)`               | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_refund_facts_stored(uuid, uuid, date, timestamptz, uuid[], uuid, uuid)`        | INVOKER  | `postgres` (owner)                 |
| `private.accounting_refund_turns(uuid, uuid, date, timestamptz, uuid, text, jsonb, boolean, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_refund_turns(uuid, uuid, date, timestamptz, uuid, text, jsonb, boolean)`       | INVOKER  | none (dropped)                     |

Migration `20270357366844_al3702_disputes.sql`. The steps of a dispute go through the review and the release of refunds, `public.read_accounting_refund_review` and `public.create_accounting_release`. No function in `public` or `tenant_guard` is new, and none has other arguments.

For the opening cutoff, the review and the report, `private.accounting_refund_facts` and `private.accounting_posted_gifts_changed` use dates from `private.effective_gift_dispute_steps`. Both definer functions check the current tenant. The guard has no direct access to the view. Foreign keys still refer to the original steps.

The guard already reads `private.gift_dispute_steps` and `public.gift_disputes` through its own policies, so the new functions run with no more rights than their caller. None of them writes. Two of the three functions that were dropped and created again, `private.accounting_refund_facts` and `private.accounting_refund_facts_stored`, answer one more column, the step of the dispute. The first still refuses any organization but the one the command entered. `private.accounting_refund_turns` takes one more argument, the account role that the rules name for a lost dispute.

It replaces these functions with the same owner, mode and grantees: `private.accounting_cost_candidate`, `private.accounting_gift_admission`, `private.accounting_gift_standing`, `private.accounting_mapping_waiting`, `private.accounting_policy_content`, `private.accounting_posted_gifts_changed`, `private.accounting_posting_intent_complete`, `private.accounting_refund_candidate`, `private.accounting_refund_release_complete`, `private.accounting_refund_totals`, `private.accounting_release_evidence`, `private.accounting_store_refund`, `private.accounting_terms_sets`, `private.native_book_guards`, `private.native_entry_faults`, `private.native_entry_source`, `private.native_line_restrictions`, and `tenant_guard.read_accounting_release`.

`private.accounting_dispute_standing` came with this migration too; its grantees stand in [the note about disputes at an opening](al-3702-disputes-at-the-opening.md).

No table's grants change. No answer names a donor or a missionary: a step carries its dispute's ID, its place in the dispute, the amounts and its days, and the line that shows what the payment processor owes names no missionary.
