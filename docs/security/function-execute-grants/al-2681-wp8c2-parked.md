## AL-2681 WP8c2 parked provider work

| Function                                                                                         | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.donation_saga_outbox_provider_rules()`                                                  | INVOKER  | `postgres` (owner)                      |
| `private.parked_visible_fields()`                                                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_work_page(uuid,timestamptz,uuid,integer)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_payment_proof(uuid,uuid,text,boolean)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_checkout_matches(uuid,uuid,uuid,jsonb)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_payment_outcome(uuid,uuid,integer)`                                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.parked_provider_work(uuid,timestamptz,uuid,integer)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.parked_provider_work(timestamptz,uuid,integer)`                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.resolve_parked_provider_work(text,uuid,integer,text,text,boolean,uuid,jsonb)`            | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.parked_operation_generation(uuid,uuid,integer)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.stamp_dead_letter_generation()`                                                         | INVOKER  | `postgres` (owner)                      |
| `private.check_observation_intake_object()`                                                      | INVOKER  | `postgres` (owner)                      |
| `private.refuse_superseded_payment_reference()`                                                  | DEFINER  | `postgres` (owner)                      |
| `private.transfer_parked_payment_reference(uuid,uuid,uuid,text)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270103010000_wp8c2_parked.sql` checks the selected staff assignment and provider-action capability at the database boundary. Only verified exceptional collections enter the held staff-allocation path. The donation trigger checks superseded sources against sealed decisions. Only the trigger reads those decisions on behalf of a donation writer. The held intake starts with the default pending status. Down revokes authenticated execution on both entry points and both wrappers and keeps the reference guard active for existing decisions.
