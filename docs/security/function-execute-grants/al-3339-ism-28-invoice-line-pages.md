## AL-3339 ISM-28 invoice line pages

| Function                                                 | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.apply_invoice(uuid, uuid, integer, jsonb)` | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270311040000_al3339_ism28_invoice_line_pages.sql` replaces the body and keeps its signature, owner, attributes and grants. A paid invoice whose stored event says more lines exist than it lists is now checked against the complete line list the provider read passes as `p_payments`, when that read is the same invoice and its list is complete. That list must pass every existing check, the fee-cover line included. Every other invoice is checked as before, and any shortfall still holds the invoice for review. The outcome records `line_source`.

`rollback_20270311040000_al3339_ism28_invoice_line_pages.sql` restores the earlier body. Gifts recorded meanwhile stay recorded.
