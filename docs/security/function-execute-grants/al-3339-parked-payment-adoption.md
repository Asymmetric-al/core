## AL-3339 ISM-02 parked payment adoption

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.payment_awaits_invoice(uuid, text, boolean, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_bound_payment(uuid, uuid, text, uuid, uuid, jsonb, timestamptz)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_item_evidence(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_payment_outcome(uuid, uuid, integer)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357369000_al3339_parked_payment_adoption.sql` adds `private.payment_awaits_invoice`, which answers whether a payment belongs to an invoice. The four other functions call it, so the account comparison does not report such a payment as unmatched, staff cannot adopt it as a one-time gift, and a payment event for it is left to its invoice. Their owners, modes and grants do not change.

The migration also adds `private.listed_payment_invoices`, the invoice that a provider listing named for a payment Core holds no gift for. Row-level security is forced, and only `tenant_guard` may select or insert, inside the entered tenant.
