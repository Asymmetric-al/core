## AL-695 what a monthly gift was for at sign-up

| Function                                                                   | Security | EXECUTE grantees (exact) |
| -------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.monthly_signup_terms(uuid,uuid,integer,uuid,uuid,boolean,bigint)` | INVOKER  | `postgres` (owner)       |
| `private.purpose_recurring_line_term()`                                    | DEFINER  | `postgres` (owner)       |
| `private.signup_terms_of_intake_line()`                                    | DEFINER  | `postgres` (owner)       |
| `private.signup_terms_of_posted_line()`                                    | DEFINER  | `postgres` (owner)       |
| `private.purpose_posted_gift_successor()`                                  | DEFINER  | `postgres` (owner)       |

Migration `20270350040000_al695_monthly_signup_purpose.sql` adds these five functions. The last four are triggers. `private.purpose_recurring_line_term` saves what a monthly gift line is for on each new `public.recurring_line_terms` row. `private.signup_terms_of_intake_line` and `private.signup_terms_of_posted_line` add the sign-up terms to the value that `20270313060000` saves on each new gift line. `private.purpose_posted_gift_successor` saves the fund that a fund correction moved money to. They run as their owner, because the roles that take, post and correct gifts cannot read every fact they need, and they work from the tenant of the new row. `private.monthly_signup_terms` finds the terms a payment was charged under and runs only inside two of those triggers.

The migration also replaces `private.recurring_gift(uuid,uuid,jsonb,bigint,text,text,uuid,text,jsonb)` in place with the same signature, owner, grants and empty search path. It now saves the payment on the donation before it adds the gift lines, so that the lines can find their terms. The rollback file drops the five new functions and restores the earlier body of `private.recurring_gift`.

`purpose_snapshot` has no direct reader but its owner, `postgres`, on both tables. The migration replaces the table-wide `SELECT` of `tenant_guard` on `public.recurring_line_terms` with `SELECT` on each earlier column. The rollback file keeps the narrower `SELECT`.
