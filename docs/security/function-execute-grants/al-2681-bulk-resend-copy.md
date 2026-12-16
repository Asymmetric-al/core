## AL-2681 bulk resend copy

| Function                                                                                   | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.receipt_copy_parent(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270215010000_al2681_bulk_resend_carries_copy.sql` adds
`private.receipt_copy_parent`, which returns the newest receipt delivery of
one gift in one organization. Its only caller is the bulk receipt command.
The migration revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by
name before granting `tenant_guard`.

The migration patches the body of `tenant_guard.request_receipt_resends` by
text and does not replace it whole. Its marks, owner and grants stay as
`20270175010000` set them. An item marked `"copy": true` is queued with the
gift's newest receipt delivery as its parent.
