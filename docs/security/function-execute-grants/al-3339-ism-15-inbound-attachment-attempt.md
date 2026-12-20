## Functions changed by AL-3339 (ISM-15, inbound attachment attempts)

| Function                                                                                  | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.inbound_email_record_attachments(uuid, uuid, text, integer, integer, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270275010000_al3339_inbound_attachment_attempt.sql` replaces
the worker command in place. It records an attachment result only when the
attempt advances the current count by one. The public wrapper, ownership
and grants are unchanged.
