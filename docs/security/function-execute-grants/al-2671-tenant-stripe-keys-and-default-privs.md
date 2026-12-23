## AL-2671 Tenant Stripe key columns, default function privileges and the receipt download audit

| Function                                                                                  | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql` replaces the body in place to accept one more action, `receipt_file_downloaded`, which needs `admin.gifts.manage`. `CREATE OR REPLACE` keeps its owner and grants. The same migration revokes the default EXECUTE of `PUBLIC` on every function that `postgres` or `tenant_guard` creates from then on, in every schema; no existing function's grants change.
