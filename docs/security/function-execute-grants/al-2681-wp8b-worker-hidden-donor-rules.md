## AL-2681 WP8b worker hidden-donor rules: page labels, partner rows by id and the follower figure

| Function                                                                  | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.worker_visible_donor_figures(uuid, uuid, uuid[])`                | INVOKER  | `postgres` (owner)                  |
| `public.missionary_posted_lines_page(date, date, uuid, integer, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_own_partners(uuid[], integer, integer)`                | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_own_follower_requests()`                               | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270200010000_al2681_worker_hidden_donor_rules.sql` adds the owner-only helper `private.worker_visible_donor_figures`, which computes a donor's figures from one worker's current posted lines (designated money, no donor-paid fee) for the donors `private.worker_visible_donor_ids` shows, and returns no row for a null organization, a null worker or a null list. It refuses `EXECUTE` to `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. The worker partner reader and the follower-request reader both read it. The worker ledger page now gives a line's designation label only where it gives the donor id, and the partner reader asked by id returns a donor outside the worker's ministry through an old donation or a pledge only when that donor is visible and the old donation is not anonymous. The three replaced functions keep their signatures, column lists, marks, owner `postgres`, `SET search_path = ''` (the page also keeps `plan_cache_mode = force_custom_plan`) and `EXECUTE` for `authenticated` only, and they stay on `AUTHENTICATED_DEFINERS`.
