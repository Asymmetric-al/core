## AL-2671 R36b: a missionary's search in their own tasks ignores accents (foundation review FR-76)

| Function                                                                                                    | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357365650_al2671_r36b_task_search_without_accents.sql` updates the task search in place. It rejects terms longer than 500 characters and compares a partner's stored name only when the missionary may see it. It calls `authz.search_term` and `authz.search_matches` as their owner. Its signature, owner, security mode, settings and grants do not change, and neither do the tasks and partner names a missionary may see. The rollback file restores the comparison and runs before the rollback of `20270357365600`, which drops those two functions.
