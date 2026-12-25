## AL-2671 close direct reads (retired report functions, one partner reader)

| Function                                                                                       | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer)`                            | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_missionary_labels(uuid, uuid[])`                                                   | INVOKER  | none (dropped)                      |
| `public.staff_giving_report(text, date, date, jsonb, text, integer)`                           | DEFINER  | none (dropped)                      |
| `public.staff_giving_report_members(text, text, text, date, date, jsonb, text, uuid, integer)` | DEFINER  | none (dropped)                      |
| `private.giving_report_rows(uuid, text, date, date, text, boolean, boolean, boolean)`          | INVOKER  | none (dropped)                      |
| `private.giving_report_request(text, date, date, jsonb, integer)`                              | INVOKER  | none (dropped)                      |
| `private.giving_report_population(uuid, date, date)`                                           | INVOKER  | none (dropped)                      |

Migration `20270357399000_al2671_close_direct_reads.sql` drops the six functions no release calls: staff reports come from `public.staff_giving_report_snapshot`, and worker names from the worker's Party. It recreates `public.missionary_own_pledge_rows` without its result column `payment_method`, which was always empty; its owner, mode, settings and grants are the ones it had.

The rollback file recreates all seven as they were.
