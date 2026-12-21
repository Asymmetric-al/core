## AL-2671 FR-02 donor monthly-gift stop while the organization is suspended

| Function                                                       | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.begin_donor_stop_command(uuid)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.recurring_stop_donor(uuid, uuid, uuid)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.cancel_recurring(uuid, uuid, integer, text)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.donor_live_recurring_commitments(uuid, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.donor_live_recurring_commitments(uuid, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.current_user_suspended_donor_assignments()`            | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270255010000_al2671_suspended_donor_stop.sql` lets a donor stop
their own monthly gift while the organization is suspended (plan 5.5, "Tenant
status by operation"). `tenant_guard.begin_donor_stop_command(uuid)` is the
opening of two commands only, which the catalog gate pins: a `postgres`-owned
invoker that only the guard may execute. It is
`tenant_guard.begin_human_command`'s no-capability path for a donor row, with
one difference: the organization may be active or suspended, read FOR SHARE
through `private.share_lock_tenant`. A closed organization is still refused.
`private.recurring_stop_donor(uuid, uuid, uuid)` resolves the donor through the
account link as `private.recurring_donor` does, under the same rule.

`tenant_guard.cancel_recurring` keeps its signature, owner and grants and now
opens with the new opening. `tenant_guard.donor_live_recurring_commitments` and
its `public` invoker wrapper are new: the read of the one page the donor portal
serves for a suspended organization, the donor's live monthly gifts with
editing off. `public.current_user_suspended_donor_assignments()` is a
`postgres`-owned definer keyed on `auth.uid()` that returns only the caller's
own live donor assignments in suspended organizations, so the portal can send
that donor to the page. `anon`, `authenticated`, `service_role` and `PUBLIC` are
revoked by name before each grant of a new function. The rollback restores
`tenant_guard.cancel_recurring` as `20270233010000` wrote it and drops the other
five functions, which then have no grantees.
