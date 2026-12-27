## Functions changed by AL-2671 FR33a (finding FR-33, every organization's due gifts and receipt files get a turn)

| Function                                                   | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------- | -------- | ---------------------------------- |
| `public.auto_post_due_work(integer, uuid[])`               | INVOKER  | `postgres` (owner), `service_role` |
| `public.money_due_work(integer)`                           | INVOKER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_claim(integer, integer, uuid[])` | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_claim(integer, integer)`         | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270315010000_al2671_fair_posting_and_receipt_queues.sql` adds `public.auto_post_due_work(integer, uuid[])`, which lists the gifts due for automatic posting one organization after another and takes the ids of the gifts a run has already tried, so that it can count the turns each organization has had, and an overload of `public.gift_receipt_file_claim` that claims receipt files the same way. The overload takes the ids of the files a run has already claimed, and only a run's first claim, with no ids, adds the file rows still missing. Like the other receipt file functions, it takes no storage key and no organization from its caller; the posting list takes no organization either.

The migration replaces `public.money_due_work(integer)`, whose `auto_post` rows now come from the new function, and `public.gift_receipt_file_claim(integer, integer)`, which now calls the overload. Both keep their owner, marks and grants. The two added functions are revoked from `PUBLIC`, `anon`, `authenticated` and `tenant_guard`, and granted to `service_role` alone, as every caller is a schedule.

The rollback drops the two added functions and restores both replaced functions exactly as they were.
