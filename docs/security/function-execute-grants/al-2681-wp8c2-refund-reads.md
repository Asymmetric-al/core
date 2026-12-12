## AL-2681 WP8c2 parked refund reads

| Function                                                                                         | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.claim_parked_refund_read(uuid,uuid,integer)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.record_parked_refund_read(uuid,uuid,integer,jsonb)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_refund_check(uuid,uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_refund_observations(uuid,uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_work_page(uuid,timestamp with time zone,uuid,integer)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.money_due_work(integer)`                                                                 | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.claim_provider_operation(uuid,uuid,integer)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)`                         | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270167010000_wp8c2_parked_refund_reads.sql` adds the first four helpers. The eight existing functions retain their owners, marks and grants. All use an empty search path and are parallel unsafe. The page, refund check and signed observation lookup are stable. The others are volatile.

The entered worker writes read attempts, deadlines and evidence on the existing private reservation. The pre-bound due-work query gets column SELECT for the tenant and operation IDs, next check time and failure count only. The human command still requires `contributions.use_provider_actions` on the caller’s assignment. The observation lookup reads signed deliveries and their gift records under the caller’s tenant policies. It grants no access to the application roles.

The entered reducer can retain one direct success in `private.gift_refunds.signed_success_event_id` under the existing table privileges. Adding this nullable column takes ACCESS EXCLUSIVE on the private table without a rewrite. No application role gains access. The lookup rechecks the referenced signed delivery in the same tenant, account, mode, payment and currency. The original first and terminal events remain authoritative for identity and failure.

Migration `20270168010000_wp8c2_validate_refund_read_provenance.sql` validates the expanded repair-case constraint separately. It indexes unsettled refund deliveries and processed charge summaries by tenant, provider account, mode, delivery state and event time. The index build takes a SHARE lock on the events table, with a one-second lock timeout and a three-second statement timeout.
