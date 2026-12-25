## AL-1080 what the payment provider says about payouts and balance movements

| Function                                                         | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.keep_processor_payouts(uuid, uuid, jsonb, text)`        | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.keep_settlement_components(uuid, uuid, jsonb, text)`    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_catalog_version()`                           | INVOKER  | `postgres` (owner)                     |
| `private.settlement_component_class(text, text)`                 | INVOKER  | `postgres` (owner)                     |
| `private.settlement_component_ok(jsonb)`                         | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_next_read(uuid)`                             | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_organization_active(uuid)`                   | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_payout_ok(jsonb)`                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_payouts_to_read(uuid, text)`                 | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_read_refusal(uuid, text, boolean)`           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `public.record_settlement_failure(uuid, uuid, text)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.record_settlement_page(uuid, uuid, jsonb)`               | INVOKER  | `postgres` (owner), `service_role`     |
| `public.settlement_due_work(integer)`                            | INVOKER  | `postgres` (owner), `service_role`     |
| `public.start_settlement_read(uuid)`                             | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.record_settlement_failure(uuid, uuid, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_settlement_page(uuid, uuid, uuid, jsonb)`   | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.start_settlement_read(uuid, uuid)`                 | DEFINER  | `tenant_guard` (owner), `service_role` |
