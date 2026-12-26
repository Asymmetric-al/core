## AL-2671 search page limits

| Function                                                                       | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------ | -------- | ----------------------------------- |
| `public.search_donor_ids(uuid, text, integer)`                                 | INVOKER  | `postgres` (owner), `authenticated` |
| `public.search_support_tickets(uuid, text, text[], text, text, uuid, integer)` | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357366403_al2671_search_page_limits.sql` limits a page to 201 donor IDs or 500 tickets. Its rollback restores the limits from `20270357366401`. Both preserve the signatures, owners and grants.
