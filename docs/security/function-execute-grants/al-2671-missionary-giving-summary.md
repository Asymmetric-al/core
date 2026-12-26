## AL-2671 missionary giving summary

| Function                                             | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_giving_summary(timestamptz,date)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364740_al2671_missionary_giving_summary.sql` adds it, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before the grant. It resolves the caller through `private.require_caller_missionary_worker()`, so the organization and the worker never come from an argument. It is on `AUTHENTICATED_DEFINERS`.

It answers the caller's completed giving added up per gift date, kind and currency, and for the last 12 months the number of gifts, the middle gift and how many named partners of the year before gave again. The caller could already read each of these gifts one by one through `public.missionary_posted_gift_history` and `public.missionary_own_legacy_gifts`. The answer holds no partner id and no name.
