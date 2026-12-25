## AL-2671 R66 imported gifts on Contributions

| Function                                                                                                                                                                          | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357384100_al2671_r66_imported_gifts_on_contributions.sql` adds `public.staff_gift_list`, the reader of Mission Control's Contributions list and of the sheet of one gift. It answers the gifts of `public.staff_contribution_list` and, in the same order and pages, the posted gifts that have no intake row: gifts that an organization imported. `posted_only` marks such a gift and `recorded_outside_asym` says that the money did not come through Asym.

The function is `STABLE`, `SET search_path = ''`, owned by `postgres` and listed in `AUTHENTICATED_DEFINERS`. It takes the organization from the request's assignment, never from an argument, and refuses with `42501` a caller who is not staff or lacks `admin.gifts.manage`, like `public.staff_contribution_list`. `private.staff_sees_anonymous_giver` decides who sees the giver of an anonymous imported gift, as for every other gift: for everyone else the row has no `donor_id`, says `giver_withheld`, and is not found by a search for its giver. A gift that is marked anonymous after it was posted counts as anonymous. The answer names no worker or fund and no payment processor id.

The migration replaces one function in place with the same signature, owner, marks and grants. `public.staff_giving_report_snapshot` adds `posted_gift_ids` to the members of a fund, the ids of the imported gifts it already counts. The rollback file restores it and drops the new function.
