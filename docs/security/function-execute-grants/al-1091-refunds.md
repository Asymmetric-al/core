## AL-1091 refunds and failed refunds go into books that Asym keeps

| Function                                                                                                          | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_accounting_refund_review(uuid, uuid, date, uuid, jsonb)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_refund_review(uuid, uuid, date, uuid, jsonb)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb)`                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid)`                                    | INVOKER  | none (dropped)                          |
| `tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid)`                              | DEFINER  | none (dropped)                          |
| `private.accounting_refund_facts(uuid, uuid, date, timestamp with time zone, uuid[], uuid, uuid)`                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_facts_stored(uuid, uuid, date, timestamp with time zone, uuid[], uuid, uuid)`          | INVOKER  | `postgres` (owner)                      |
| `private.accounting_refund_complete(private.accounting_posting_intents)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.accounting_refund_release_complete(private.accounting_releases)`                                         | INVOKER  | `postgres` (owner)                      |
| `private.accounting_effect_parts(uuid, uuid)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_funds_named(uuid, jsonb)`                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_gift_standing(uuid, uuid, jsonb)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_opening_covers_gift(uuid, uuid, date, timestamp with time zone)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_reduction_fund(jsonb, jsonb)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, jsonb, boolean, text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_choices_valid(jsonb)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_fact_id(uuid, text, text)`                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_parts(uuid, uuid, jsonb, text, jsonb, jsonb)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_totals(jsonb)`                                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_refund_turns(uuid, uuid, date, timestamp with time zone, uuid, text, jsonb, boolean)`         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_restricted_balances(uuid, uuid, bigint, uuid[])`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_store_refund(uuid, uuid, bigint, text, jsonb, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366794_al1091_refunds.sql`. `read_accounting_refund_review` is new. Its first statement enters the organization and asks for `accounting.view`; it writes nothing. `create_accounting_release` is dropped and created again in one transaction with one more argument, `p_refunds`, that has a default. It still asks for `accounting.release` first, and a caller that leaves the argument out gets what it got before.

`tenant_guard` may not read the entries of a posted gift. One DEFINER function of `postgres` answers for it: `private.accounting_refund_facts` gives the refunds that Giving recorded and how many of them the opening holds. It refuses unless the organization it is asked for is the one the command entered. Its answer holds no donor, no provider's text and no missionary. The checks at commit run without a command, so they ask `private.accounting_refund_facts_stored` themselves, and no role but its owner may call it. Only `private.accounting_store_refund` writes: the intent of one refund with its lines.

It replaces these functions with the same owner, mode and grantees: `private.accounting_policy_content`, `private.accounting_gift_content`, `private.accounting_gift_admission`, `private.accounting_posting_intent_complete`, `private.accounting_release_complete`, `private.accounting_release_lines`, `private.accounting_release_evidence`, `private.native_entry_source`, `private.accounting_posted_gifts_changed`, `private.accounting_terms_sets`, `tenant_guard.read_accounting_releases`, `tenant_guard.read_accounting_release_review` and `tenant_guard.read_accounting_release`.

The migration also changes `tenant_guard.approve_native_books` to check refunds before approving the opening. It keeps the same owner, security mode and execute grants.

No table's grants change. The digest of a refund release holds a value of each gift that nobody is shown, so it doesn't tell which missionary a gift was toward.
