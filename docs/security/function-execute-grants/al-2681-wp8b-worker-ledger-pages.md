## AL-2681 WP8b worker posted-ledger line pages

| Function                                                                  | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_posted_lines_page(date, date, uuid, integer, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_posted_effective_lines(date)`                          | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270188010000_al2681_worker_ledger_pages.sql` adds the worker-scoped keyset posted-ledger line page RPC `public.missionary_posted_lines_page` delegating to `private.tenant_posted_lines_page` and upgrades `public.missionary_posted_effective_lines(date)` to resolve the caller worker once with `plan_cache_mode = force_custom_plan` while hiding donor identity for both anonymous gifts and restricted donors. Both functions resolve scope through `private.require_caller_missionary_worker()` (raising `42501` when absent or unauthorized), are owned by `postgres`, execute with `SET search_path = ''`, grant `EXECUTE` solely to `authenticated`, and appear on `AUTHENTICATED_DEFINERS`.
