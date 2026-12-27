## AL-2671 recurring donor page masks a worker's fund name (foundation review FR-123)

| Function                                                           | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.recurring_donor_page(uuid, uuid, integer, uuid, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner) |

Migration `20270322010000_al2671_recurring_donor_fund_masking.sql` replaces the function in place as its owner. Its signature, marks and grants do not change, and the migration issues no function grant or revoke. A monthly line to a worker's fund now shows the worker's public name instead of the stored fund name, by the rule of `public.donor_fund_label`: `Missionary support` for a worker marked do-not-publish or without a public name. The page runs as `tenant_guard`, which may not execute `public.donor_fund_label` and reads only named columns of `public.funds`, so the function applies the rule through `private.worker_public_name_in_tenant`, which the guard already holds and which refuses another tenant. Both donor readers built on the page, `public.donor_recurring_commitments` and `public.donor_live_recurring_commitments`, change with it. The rollback file restores the earlier body with the same grants.
