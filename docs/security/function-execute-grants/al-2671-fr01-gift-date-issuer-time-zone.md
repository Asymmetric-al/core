## Functions changed by AL-2671 FR01 (finding FR-01, gift dates in the issuer's tax time zone)

| Function                                                                         | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.is_tax_time_zone(text)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.legal_entities_tax_time_zone_guard()`                                   | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.set_legal_entity_tax_time_zone(uuid, uuid, text, text)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_legal_entity_tax_time_zone(uuid, uuid, text, text)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.list_payment_legal_entities(uuid)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.provision_tenant(text, text, text, text, text, text)`                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.provision_tenant(text, text, text, text, text, text, text)`            | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.provision_tenant(text, text, text, text, text, text, text)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.staged_gift_paid_at(uuid, uuid, text, text)`                            | INVOKER  | `postgres` (owner)                      |
| `private.staged_gifts_resolve_gift_date()`                                       | DEFINER  | `postgres` (owner)                      |
| `private.date_adopted_snapshot_gift()`                                           | DEFINER  | `postgres` (owner)                      |
| `private.legal_entities_resolve_waiting_gifts()`                                 | DEFINER  | `postgres` (owner)                      |
| `private.staged_gifts_date_intake()`                                             | DEFINER  | `postgres` (owner)                      |
| `private.donations_seal_gift_date()`                                             | DEFINER  | `postgres` (owner)                      |
| `private.posted_gifts_insert_guard()`                                            | DEFINER  | `postgres` (owner)                      |
| `private.gift_receipt_facts_insert_guard()`                                      | DEFINER  | `postgres` (owner)                      |
| `public.money_due_work(integer)`                                                 | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270257010000_al2671_issuer_tax_time_zone.sql` adds the tax time zone command, a guarded human command that needs `payments.manage_account` and fresh staff proof, with its `public` wrapper. It also adds the 7-argument provisioning form with its wrapper, the zone validator and its trigger function. It replaces `tenant_guard.list_payment_legal_entities` in place, and its answer gains `tax_time_zone`. Both provisioning forms check the operator. The existing 6-argument `platform.provision_tenant` delegates to the new form with a null zone, preserving the request digest. Its public wrapper is unchanged.

Migration `20270257020000_al2671_gift_date_at_payment.sql` adds the payment-time reader and five trigger functions. The adoption trigger takes the payment time only from the case identified by the recorded resolution. It replaces the two posting functions, the two insert guards and `public.money_due_work` in place, keeping their signatures, owners, marks and grants. None of these functions is granted to a request role beyond what the table shows. The two rollback files drop the added functions and restore each replaced function as it was, with the same grants.
