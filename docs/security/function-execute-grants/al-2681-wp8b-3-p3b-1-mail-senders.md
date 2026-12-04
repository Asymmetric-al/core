## Functions changed by AL-2681 (WP8b pull request 3, P3b-1: the remaining senders)

| Function                                                                       | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------ | -------- | ---------------------------------- |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text)`              | INVOKER  | none (dropped)                     |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)`     | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text)`              | INVOKER  | none (dropped)                     |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz)` | INVOKER  | `postgres` (owner), `service_role` |
| `public.defer_eve_notification_attempt(uuid, uuid, uuid, timestamptz, text)`   | INVOKER  | `postgres` (owner), `service_role` |

`20261213010000_wp8b_3_p3b_1_mail_senders.sql` drops the six-argument claim of
the mail gateway and creates it again with a seventh argument, `take_up`
(default false), with the same mode and grantees. For a gift's first receipt
it reads the gift's row FOR KEY SHARE, so a correction and a claim of the same
gift never pass each other. On the mail schedule's take-up it withholds the
receipt (`gift_refunded`) when the gift reads refunded, however late the
refund came after the take-up's own check; a staff send keeps its own rule.
It withholds the receipt (`receipt_superseded`) once the gift has an applied
correction that changes what a receipt shows: the corrected receipt replaces
it. A granted claim also answers its `claimed_at`. The same file drops the
six-argument settle and creates it again with a seventh argument,
`claimed_at` (default NULL), with the same mode and grantees: failed, unknown
and uncertain change a record only while it is submitting under that claim,
and sent is kept from any caller. It creates
`public.defer_eve_notification_attempt`, which puts a notification the
current sweep leased back as it was before the lease, due at the given time,
without counting an attempt: the delivery calls it only when the mail claim
refused the notification's record because the earlier call is still inside
the claim's ten minutes. It changes only a row still leased under the given
token. The migration revokes `PUBLIC`, `anon`, `authenticated` and
`service_role` by name before granting. No grant on any table changes.
