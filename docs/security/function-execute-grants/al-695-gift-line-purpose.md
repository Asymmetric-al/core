## AL-695 what each gift line was for

| Function                                                                        | Security | EXECUTE grantees (exact) |
| ------------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.line_purpose_target(uuid,uuid,uuid)`                                   | INVOKER  | `postgres` (owner)       |
| `private.line_purpose_at_posting(jsonb,jsonb)`                                  | INVOKER  | `postgres` (owner)       |
| `private.line_purpose_digest(jsonb)`                                            | INVOKER  | `postgres` (owner)       |
| `private.line_purpose_value(jsonb,bigint,text,boolean,boolean,text,jsonb,text)` | INVOKER  | `postgres` (owner)       |
| `private.purpose_donation_intake_line()`                                        | DEFINER  | `postgres` (owner)       |
| `private.name_posted_gift_line()`                                               | DEFINER  | `postgres` (owner)       |

Migration `20270313060000_al695_gift_line_purpose.sql` adds the first five functions and replaces `private.name_posted_gift_line` in place with the same signature, owner, grants and empty search path. `private.purpose_donation_intake_line` is the trigger that saves what a gift was for on each new `public.donation_intake_lines` row. `private.name_posted_gift_line` still saves the public name on each new `public.posted_gift_lines` row and now also saves what the line was for. Both run as their owner, because the roles that take and post gifts cannot read every fact they need, and both work from the tenant of the new row. The four helpers build the value and run only inside those two triggers. The rollback file drops the five new functions and restores the earlier body of `private.name_posted_gift_line`.

The saved value, `purpose_snapshot`, has no direct reader but its owner, `postgres`, on both tables: a posted line can name a worker who is restricted later. The intake line keeps the worker's ID and no name. `public.posted_gift_lines` already gives `SELECT` by column. The migration replaces the table-wide `SELECT` of `tenant_guard` on `public.donation_intake_lines` with `SELECT` on each earlier column. The rollback file keeps the narrower `SELECT`.
