## AL-2671 partner gifts

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_partner_gifts(uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357368100_al2671_partner_gifts.sql` adds it, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before the one grant. It is on `AUTHENTICATED_DEFINERS`.

It resolves the caller through `private.require_caller_missionary_worker()`, so the organization and the worker never come from an argument. It answers at most 250 gifts of one partner who may be named to that worker. An anonymous gift is never in the answer.

The rollback file drops the function.
