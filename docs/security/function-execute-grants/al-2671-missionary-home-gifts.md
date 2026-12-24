## AL-2671 missionary Home gifts

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.missionary_recent_gifts()`                    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.missionary_named_partners(uuid[])`            | DEFINER  | `postgres` (owner), `authenticated` |
| `private.worker_posted_gifts(uuid,uuid,date,integer)` | INVOKER  | `postgres` (owner)                  |

Migration `20270357366000_al2671_missionary_home_gifts.sql` adds them, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before any grant. The two public functions resolve the caller through `private.require_caller_missionary_worker()`, so the organization and the worker never come from an argument. They are on `AUTHENTICATED_DEFINERS`.

- `missionary_recent_gifts` answers the caller's newest 250 posted gifts with money left after refunds: what `public.missionary_posted_gift_history` already gives the same caller, added up per gift. A partner's id is there only when the gift is not anonymous and `private.donor_named_to_worker` allows it.
- `missionary_named_partners` answers name, email and picture of the partners it is asked about, at most 250, whom `private.donor_named_to_worker` names to the caller: the ones `public.missionary_own_partners` already names to them. It leaves the others out.
- `worker_posted_gifts` does the single pass over the ledger. Only its owner runs it, inside the public readers.
