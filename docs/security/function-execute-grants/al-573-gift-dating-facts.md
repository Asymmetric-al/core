## AL-573 how each gift's date was decided

| Function                                           | Security | EXECUTE grantees (exact) |
| -------------------------------------------------- | -------- | ------------------------ |
| `private.contribution_dating_facts_insert_guard()` | DEFINER  | `postgres` (owner)       |
| `private.provider_gift_method(jsonb)`              | INVOKER  | `postgres` (owner)       |
| `private.posted_gifts_record_dating_fact()`        | DEFINER  | `postgres` (owner)       |

Migration `20270271020000_al573_gift_dating_facts.sql` adds the three functions and replaces none. `private.posted_gifts_record_dating_fact` is the insert trigger of `public.posted_gifts` that writes the first row of `public.contribution_dating_facts` for the gift, in the gift's own transaction. It runs as its owner because no role that posts a gift may write that table. `private.provider_gift_method` reads the tender from the provider's PaymentIntent and answers `NULL` when it does not name exactly one method. It answers `NULL` for an invoice, whose settings say which methods are allowed and not which one was used. `private.contribution_dating_facts_insert_guard` checks that a later revision follows the one directly before it with the same tender, and computes each row's digest. The rollback file drops the trigger on `public.posted_gifts` and its two functions; the table and its guards stay.
