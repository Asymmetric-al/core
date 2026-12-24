## AL-2671 monthly partners and committed amount for a missionary

| Function                                    | Security | EXECUTE grantees (exact)            |
| ------------------------------------------- | -------- | ----------------------------------- |
| `private.worker_monthly_lines(uuid, uuid)`  | INVOKER  | `postgres` (owner)                  |
| `public.missionary_monthly_support(uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357295000_al2671_missionary_monthly_support.sql` adds both, each owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before the one grant. `public.missionary_monthly_support` resolves the caller through `private.require_caller_missionary_worker()`, so the organization and the worker never come from an argument. It answers how many givers support the worker monthly, the committed amount per currency, and which partners named to that worker give monthly. It counts current recurring commitments to the worker or to a fund of the worker, and each giver's newest active recurring pledge. A donor's id is in the answer only where `private.donor_named_to_worker` holds and the gift was made by name; `p_donor_ids` narrows that list and changes neither the count nor the amounts. `private.worker_monthly_lines` reads the lines for it and is not callable by any request role. The `public` reader is on `AUTHENTICATED_DEFINERS`.
