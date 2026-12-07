## Functions changed by AL-2681 (refund and dispute follow-ups)

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `private.available_dispute_cents(uuid,uuid,text,text,uuid)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.reviewed_open_dispute_events(uuid,uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)`   | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.reduce_deferred_refund(uuid,uuid,integer)`    | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270123010000_wp8c2_refund_dispute_followups.sql` counts signed open disputes awaiting review against their original payment. An accepted case reconciles matching observations of the same amount without changing the signed payload.
