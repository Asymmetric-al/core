## AL-696 close every kind of fund

| Function                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.close_organization_fund(uuid, uuid, text)`             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.check_publish_worker_safety(uuid, uuid[], uuid[], text)`    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.web_studio_fund_subject(uuid, uuid)`                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.unavailable_site_funds(public.site_releases)`               | INVOKER  | `postgres` (owner)                      |

Migration `20270319030000_al696_close_every_fund.sql` replaces these functions
in place. Their signatures, owners and grants do not change, and
`tenant_guard` runs no new function. `close_organization_fund` closes
organization, missionary, project, campaign and other funds under
`contributions.manage_settings`, and refuses a fund Core uses itself. Its
answer leaves out the stored name and note of a fund that belongs to a worker.
The other functions count a closed fund of any of these kinds as closed.

The trigger `require_settled_fund_commitments` on `public.funds` now fires for
every fund but a system fund. Its function is unchanged.
