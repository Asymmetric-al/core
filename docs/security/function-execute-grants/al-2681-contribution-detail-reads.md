## Functions added by AL-2681 (the staff contribution gift detail on the caller's session)

| Function                               | Security | EXECUTE grantees (exact)            |
| -------------------------------------- | -------- | ----------------------------------- |
| `public.staff_staged_gift_holds(uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270204010000_al2681_contribution_detail_reads.sql` adds `public.staff_staged_gift_holds(uuid)`, which answers a held gift's holds (id, reason, created and resolved times, resolution reason) in the caller's organization, oldest first. It refuses with `42501` unless the request carries an organization, a staff read and an assignment holding `admin.gifts.manage`, and it answers no row for another organization's gift, an unknown id or `NULL`. `staged_gift_holds` itself gets no policy and no grant. `PUBLIC`, `anon`, `service_role` and `tenant_guard` hold no `EXECUTE`. The same migration grants `authenticated` `SELECT` on five columns: `contribution_adjustments.adjustment_type`, `reason`, `actor_profile_id` and `source_surface`, and `staged_gift_allocations.line_number`.
