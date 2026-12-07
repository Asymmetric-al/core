## AL-2681 WP8c2 refund and dispute follow-ups

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `donor_portal_gift_page(uuid,uuid,uuid,text,integer)`       | INVOKER  | `postgres` (owner), `service_role`     |
| `private.available_dispute_cents(uuid,uuid,text,text,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.reviewed_open_dispute_events(uuid,uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)`   | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.reduce_deferred_refund(uuid,uuid,integer)`    | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270123010000_wp8c2_refund_dispute_followups.sql` counts signed open disputes awaiting review against their original payment. An accepted case reconciles matching observations of the same amount without changing the signed payload.

The portal reads complete gifts for the donor linked to the login in the organization. A gift and its refund, reversal, attribution hold and allocations share a statement snapshot.
