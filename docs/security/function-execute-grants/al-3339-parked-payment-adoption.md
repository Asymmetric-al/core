## AL-3339 ISM-02 parked payment adoption

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.payment_awaits_invoice(uuid, text, boolean, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.payment_of_monthly_customer(uuid, text, boolean, text)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.compare_bound_payment(uuid, uuid, text, uuid, uuid, jsonb, timestamptz)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_item_evidence(uuid, text, uuid)`                                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_payment_outcome(uuid, uuid, integer)`                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.parked_snapshot_refusal(uuid, text, boolean, uuid, text)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_case_snapshot_evidence(uuid, uuid)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_work_page(uuid, timestamptz, uuid, integer)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.parked_allocation_destinations(uuid, text, uuid, integer, uuid, text, uuid[])`             | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357364359_al3339_parked_payment_adoption.sql` adds four functions:

- `private.payment_awaits_invoice` answers whether a payment belongs to an invoice. The account comparison then does not report such a payment as unmatched, staff cannot adopt it as a one-time gift, and a payment event for it is left to its invoice.
- `private.payment_of_monthly_customer` answers whether a signed payment that names no invoice was made by a customer whose monthly gifts Core bills on that account. It may be a renewal, so staff cannot adopt it as a one-time gift. The payment reducer does not ask it, so such a payment still opens a case.
- `private.parked_snapshot_refusal` says why a payment known only from the provider's listing may not be adopted yet: a payment operation may still own it, or the listing has not shown whether it has an invoice.
- `private.parked_case_snapshot_evidence` returns the listed payment and the binding an open case would be adopted from, or no row where the adoption command would refuse. The parked queue and the destination lookup read it.

Staff can dismiss an event's unmatched payment, with a reason, only while one of the first two functions answers yes for it.

The migration patches the other functions. Their owners, modes and grants do not change.

It also adds `private.listed_payment_invoices`: for a payment Core holds no gift for, the invoice that a provider listing named, or null when the payment has none. Row-level security is forced. Only `tenant_guard` may select, insert or update `invoice_id`, inside the entered tenant.
