## AL-2683 account closure mail

| Function                                         | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------ | -------- | ---------------------------------- |
| `private.require_mail_source(uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.record_mail_communication()`            | DEFINER  | `postgres` (owner)                 |

Migration `20270357366901_al2683_account_closure_mail.sql` adds the mail purpose `auth_account_closure` to both functions and to the view `tenant_guard.mail_gateway_anchors`, without a change to their owners or grants. The gateway opens this mail only for the login of the live membership it names, and only while that login has a closure code that is open, not entered yet and less than ten minutes old. `private.require_mail_source` reads that in `private.closure_codes` as its owner; no role gets a grant on the table. Migration `20270357366902_al2683_validate_account_closure_mail_checks.sql` only validates checks.
