## AL-2671 monthly gifts paused at the payment provider

| Function                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.recurring_provider_paused(uuid, uuid)`                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.recurring_schedule_facts(uuid, uuid, date)`               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.worker_monthly_lines(uuid, uuid)`                         | INVOKER  | `postgres` (owner)                      |
| `public.staff_gift_commitment(uuid)`                               | DEFINER  | `authenticated`, `postgres` (owner)     |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357361600_al2671_paused_monthly_gifts.sql` adds `private.recurring_provider_paused`, a `STABLE` reader with an empty search path that answers yes or no for one recurring cohort of one organization: the payment provider reports its subscription as paused, or holds its collection and Core did not ask for that. The four other functions are replaced and keep their signatures, owners, grants and search paths. A monthly gift that is paused at the provider, or whose pause or resume the provider did not confirm, no longer has a next date in any staff, donor or missionary list. Who is named to a missionary is unchanged, a line whose partner may not be named gets no new key, and a missionary is still not told what a donor asked for before it holds.
