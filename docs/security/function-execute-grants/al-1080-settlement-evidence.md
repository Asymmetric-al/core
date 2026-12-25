## AL-1080 settlement evidence: what the payment provider says about payouts and balance movements

| Function                                                                    | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.keep_processor_payouts(uuid, uuid, jsonb, text)`                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.keep_settlement_components(uuid, uuid, jsonb, text)`               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_catalog_version()`                                      | INVOKER  | `postgres` (owner)                     |
| `private.settlement_component_class(text, text)`                            | INVOKER  | `postgres` (owner)                     |
| `private.settlement_component_ok(jsonb)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_next_read(uuid)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_organization_active(uuid)`                              | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_payout_ok(jsonb)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_payouts_to_read(uuid, text, jsonb)`                     | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_read_refusal(uuid, text, boolean)`                      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_unread_payout_ok(jsonb, boolean)`                       | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.settlement_unread_payouts(uuid, jsonb, jsonb, jsonb, timestamptz)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `public.record_settlement_failure(uuid, uuid, text, text)`                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.record_settlement_page(uuid, uuid, jsonb)`                          | INVOKER  | `postgres` (owner), `service_role`     |
| `public.settlement_due_work(integer)`                                       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.start_settlement_read(uuid)`                                        | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.record_settlement_failure(uuid, uuid, uuid, text, text)`      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.record_settlement_page(uuid, uuid, uuid, jsonb)`              | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.start_settlement_read(uuid, uuid)`                            | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357391000_al1080_settlement_evidence.sql` adds these functions and replaces none. Only `service_role` can run a command, and each public command takes the organization from the stored account row, never from its caller. `settlement_due_work` lists the accounts to read. The three commands start a read, keep a page and record a failure.
