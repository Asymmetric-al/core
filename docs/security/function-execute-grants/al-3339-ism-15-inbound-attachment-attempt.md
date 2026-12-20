## Functions changed by AL-3339 (ISM-15, inbound attachment attempts)

| Function                                                                                  | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.inbound_email_record_attachments(uuid, uuid, text, integer, integer, text)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270275010000_al3339_inbound_attachment_attempt.sql` replaces
the worker command in place. It records an attachment result only when the
attempt advances the current count by one. The public wrapper, ownership
and grants are unchanged.

Deploy the migration before the worker. Non-retry listings send
`unless_retrying:<status>` so a concurrent staff retry keeps its claim.
Only the underlying status is stored and returned. Staff attachment retries
and older workers send the plain status.

Until old workers drain, a plain result from an earlier listing can race
a staff retry at the same count. The old command carries no request ID to
distinguish those writes. Check the originating run before attributing an
overlapping result to staff. Never replay a handoff to resolve ambiguity.
Roll back the worker and drain its pending writes before reverting the RPC.
