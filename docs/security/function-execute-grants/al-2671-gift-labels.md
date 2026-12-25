## AL-2671 gift labels (gifts without a fund, refunds of corrected gifts)

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)`               | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_posted_contribution_rows(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364000_al2671_gift_labels_and_vacuum.sql` changes no
signature, owner or grant. `donor_annual_activity` calls a gift without a fund or
worker "No fund". `staff_posted_contribution_rows` gives each line of a posted
gift the amount staff corrections added to or took from it, to the same staff
who already read the line's amount. An older correction that names no line counts
once, with the first line.

The rollback file restores the earlier bodies.
