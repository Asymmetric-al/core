## AL-2671 partners with gifts

| Function                                        | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_partners_with_gifts(uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357352800_al2671_partners_with_gifts.sql` adds it, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before the one grant. It resolves the caller through `private.require_caller_missionary_worker()`, so the organization and the worker never come from an argument. Of the partner ids it is asked about, at most 250, it answers those with a posted gift to that worker that is not anonymous and whose partner is not restricted: the partners `public.missionary_posted_effective_lines` already names to the same caller. A gift refunded in full counts. It answers no amount, no date and no id the caller did not send. The function is on `AUTHENTICATED_DEFINERS`.
