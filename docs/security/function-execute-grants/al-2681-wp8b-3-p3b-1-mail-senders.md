## Functions changed by AL-2681 (WP8b pull request 3, P3b-1: the remaining senders)

| Function                                                          | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text)` | INVOKER  | `postgres` (owner), `service_role` |

`20261213010000_wp8b_3_p3b_1_mail_senders.sql` replaces the claim of the mail
gateway with the same signature, mode and grants. For a gift's first receipt
it reads the gift's row FOR KEY SHARE, so a correction and a claim of the same
gift never pass each other. It withholds the receipt (`gift_refunded`) when
the gift reads refunded, however late the refund came after the caller's own
check, and (`receipt_superseded`) once the gift has an applied correction that
changes what a receipt shows: the corrected receipt replaces it. The
migration revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name
before granting. No grant on any table changes.
