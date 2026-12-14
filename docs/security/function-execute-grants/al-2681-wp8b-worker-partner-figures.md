## AL-2681 WP8b worker partner figures and the shared worker view of a donor

| Function                                                                  | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.worker_visible_donor_ids(uuid, uuid[])`                          | INVOKER  | `postgres` (owner)                  |
| `public.missionary_own_partners(uuid[], integer, integer)`                | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_posted_lines_page(date, date, uuid, integer, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_posted_effective_lines(date)`                          | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270194010000_al2681_worker_partner_figures.sql` adds the owner-only helper `private.worker_visible_donor_ids`, which holds the one rule for what a worker may see of a donor on a gift: the donor is shown only when the gift is not anonymous to the recipient and the donor is not restricted, with a missing donor row or a null restriction answer counted as restricted. It refuses `EXECUTE` to `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. The worker ledger page, the worker line reader and the worker partner reader use it; the partner reader's money figures now come from the worker's own current lines. The three replaced functions keep their signatures, column lists, marks, owner `postgres`, `SET search_path = ''` (the page and the line reader also keep `plan_cache_mode = force_custom_plan`) and `EXECUTE` for `authenticated` only, and they stay on `AUTHENTICATED_DEFINERS`.
