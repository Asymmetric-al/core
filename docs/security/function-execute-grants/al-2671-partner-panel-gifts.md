## AL-2671 partner panel gifts

| Function                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.worker_recurring_lines(uuid, uuid)`                        | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.worker_monthly_lines(uuid, uuid)`                          | INVOKER  | `postgres` (owner)                      |
| `public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer)` | DEFINER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)`  | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357345000_al2671_partner_panel_gifts.sql` makes the partner panel list the recurring lines that Home and Partners count, and stops the pledge reader answering a payment method. It adds `private.worker_recurring_lines`, a `STABLE` reader with an empty search path that returns the active lines, other than fee cover, given to one worker or to a fund of that worker, in one organization. `private.worker_monthly_lines` and `tenant_guard.missionary_recurring_support` now both take their lines from it. The panel also gives the pause and the resume date of a gift that is paused while its stop is pending. `public.missionary_own_pledge_rows` answers `NULL` for `payment_method`; the column stays until a later contract migration drops it. The three replaced functions keep their signatures, owners, grants and search paths, and who is named to a missionary is unchanged. The migration also closes `payment_method` of `donations` and `donor_pledges` on the missionary surface of `public.field_policies`.
