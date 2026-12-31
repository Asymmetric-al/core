## AL-2671 the fund filter matches by the effective amount

| Function                                                                                                                                                                                  | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)`         | DEFINER  | `postgres` (owner), `authenticated` |
| `private.older_gift_in_funds(uuid, uuid, uuid, bigint, bigint, text, uuid[])`                                                                                                             | INVOKER  | `postgres` (owner)                  |
| `private.posted_line_has_amount(uuid, uuid, uuid)`                                                                                                                                        | INVOKER  | `postgres` (owner)                  |

Migration `20270357366755_al2671_fund_filter_effective_amount.sql` adds the two private functions and replaces the two public functions in place. Their signatures, columns, owners, marks and grants do not change, and they answer for the same callers and the same organization as before.

- Only the fund filter changes. A posted gift matches a fund when `private.posted_gift_current_lines`, the view Reports reads, gives it an amount above zero there; `private.posted_line_has_amount` asks it for one line. Fee cover never matches.
- A gift that is not posted matches the fund of its planned allocation.
- A gift in the older format matches by its share: what is left of the gift is shared as Reports shares it, over the corrected lines, the corrected fund or the recorded allocations. A share of zero and the reserved fee fund never match. A corrected payment status counts as Reports counts it, and `donations.fund_id` no longer answers. `private.older_gift_in_funds` holds this rule. Only the owner of the two public functions can call the private ones.

The rollback file restores the two earlier bodies with the same grants and drops the two private functions.
