## AL-695 voids, write-offs, entry order and line names

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.posted_line_name(uuid,uuid,uuid)`                                                        | INVOKER  | `postgres` (owner)                  |
| `private.name_posted_gift_line()`                                                                 | DEFINER  | `postgres` (owner)                  |
| `private.number_posted_gift_entry()`                                                              | DEFINER  | `postgres` (owner)                  |
| `private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)` | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.receipt_fact_lines(uuid, uuid)`                                                          | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.donor_annual_activity(integer)`                                                           | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270268052000_al695_void_order_line_names.sql` adds the first three functions and replaces the last three in place with the same signature, owner, marks, grants and empty search path. `private.name_posted_gift_line` is the trigger that saves the public fund name or worker alias on each new `public.posted_gift_lines` row. `private.number_posted_gift_entry` is the trigger that numbers the entries of a gift under the gift's advisory lock and refuses a void or a write-off that would take its gift line below zero. Both run as their owner, because the roles that post a gift cannot read every name and balance they need. `private.posted_line_name` answers the name for the trigger and for `private.receipt_fact_lines`, both of which run as `postgres`. The rollback file drops the three new functions and restores the three earlier bodies with the same grants.
