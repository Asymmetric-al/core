## AL-555 consent snapshot

| Function                                                                   | Security | EXECUTE grantees (exact)                           |
| -------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.mail_consent_fields(jsonb, text[])`                               | INVOKER  | `postgres` (owner)                                 |
| `private.mail_consent_snapshot(public.email_send_logs)`                    | INVOKER  | `postgres` (owner)                                 |
| `private.refresh_mail_communication()`                                     | DEFINER  | `postgres` (owner)                                 |
| `private.record_mail_communication()`                                      | DEFINER  | `postgres` (owner)                                 |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)` | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |

Migration `20270271140000_al555_consent_snapshot.sql` adds the first three functions. The first two build the consent snapshot of a history row from the mail record. The third is a trigger function that carries a later consent answer from `public.email_send_logs` to `public.communication_events`; it runs as its owner, so the roles that claim mail need no right on the history tables. The last two are changed in place, and their owner, mode and grants stay as they were.
