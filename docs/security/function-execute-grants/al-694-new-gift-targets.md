## AL-694 which targets take a new gift

| Function                                  | Security | EXECUTE grantees (exact)           |
| ----------------------------------------- | -------- | ---------------------------------- |
| `private.new_gift_target(uuid,uuid,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357360300_al694_new_gift_targets.sql` adds this one function. For one organization and one fund or worker it returns the Legal Entity, its currency and a standing: `open`, `closed` or `reserved`, and no row for a target the organization does not have. `closed` covers a closed or hidden fund, a worker marked do not publish and that worker's fund. It never returns a name or why a target is closed. It runs with its caller's rights: `tenant_guard` reads under its own row security, and the `postgres`-owned definers below read as they did before.

The migration also replaces seven functions in place, with the same signature, owner, security and grants: `tenant_guard.begin_line_gift`, `tenant_guard.begin_recurring_gift`, `tenant_guard.check_signed_in_repeat_gift` and `tenant_guard.signed_in_gift` (as `tenant_guard`), and `private.giving_config_for(uuid,jsonb,uuid,uuid,text)`, `public.list_public_organization_funds` and `public.web_studio_organization_giving_fund`. Each asks `private.new_gift_target` and no longer reads a fund's status, visibility or fee-cover mark for itself. `tenant_guard.signed_in_gift` also reads the login's own monthly sign-up by its key, so that a donor can finish one begun before the target was closed; it adds no grant, because the guard owns that sign-up's writer. The rollback file restores the seven earlier bodies and drops the function.
