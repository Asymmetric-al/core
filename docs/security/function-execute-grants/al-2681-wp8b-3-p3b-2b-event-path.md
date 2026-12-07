## Functions added or replaced by AL-2681 (WP8b pull request 3, P3b-2b: the event path)

| Function                                             | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------- | -------- | ---------------------------------- |
| `public.mail_delivery_apply_event(jsonb)`            | DEFINER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_sweep(integer, text, text)`    | DEFINER  | `postgres` (owner), `service_role` |
| `public.mail_suppression_key(text)`                  | DEFINER  | `postgres` (owner), `service_role` |
| `public.mail_inbound_store(jsonb)`                   | DEFINER  | `postgres` (owner), `service_role` |
| `private.mail_reason_tokens(text)`                   | INVOKER  | `postgres` (owner)                 |
| `private.mail_bare_address(text)`                    | INVOKER  | `postgres` (owner)                 |
| `private.email_events_keep_no_address()`             | DEFINER  | `postgres` (owner)                 |
| `private.email_suppressions_normal_form()`           | DEFINER  | `postgres` (owner)                 |
| `private.email_inbound_messages_keep_organization()` | INVOKER  | `postgres` (owner)                 |
| `private.mail_suppressions_normalize()`              | INVOKER  | `postgres` (owner)                 |
| `private.mail_addresses_scrub(integer, integer)`     | INVOKER  | `postgres` (owner)                 |

`20261218010000_wp8b_3_p3b_2b_event_path.sql` replaces
`public.mail_delivery_apply_event` and `public.mail_delivery_sweep` as
`postgres`-owned definers with an empty search path, so that they write
`private.mail_event_holds`, which no API role may read or write.
`apply_event` takes the organization only from the delivery record that
carries the event's message, whatever its purpose, and holds an event that has
no message id, whose message no record carries, or that is inbound mail the
caller could not map to one organization that proved its domain. An event is
the same event under its verified `svix-id` or the id the older build used; a
repeat still applies the record's status and the suppression, which change
nothing the second time. It is the one writer of `public.email_events` and
`public.email_suppressions`. `sweep` also deletes holds received more than 90
days ago, in batches of 500 until none are left or three seconds pass.

The same file adds `public.mail_inbound_store`, the one writer of an inbound
message for the webhook: the first organization to store a message keeps it,
a replay that maps elsewhere is held, and a stored message deletes its own
holds. `private.mail_reason_tokens` keeps only the provider's bounce types and
sub-types and SMTP codes of a text; `private.mail_bare_address` reads one bare
mailbox from a header-style address, preserves its case, accepts non-NFKC
input and checks the domain after lower-casing. Three row triggers use them: `email_events_keep_no_address` (definer,
before every insert and update of `public.email_events`) drops an insert no
record carries and empties the address, link, user agent, network address,
campaign and payload, keeping a known bounce type and the bounce's tokens;
`email_suppressions_normal_form` (definer, before an insert or a change of
the address or reason) stores the key from `public.mail_suppression_key`,
refusing one it cannot read, and the reason's tokens;
`email_inbound_messages_keep_organization` (invoker, so that it sees the
caller) refuses a change of `tenant_id` to every role but the table's owner.
No API role may execute any of the private functions.

`20261218010100_wp8b_3_p3b_2b_event_path_contract.sql` revokes every privilege
on `public.email_suppressions` and `public.email_events` from `service_role`
and grants `SELECT` back, then adds `private.mail_addresses_scrub(rows,
seconds)`, an invoker that only its owner runs: one pass by key over the event
rows, the event-written record errors, the test-send records and the
suppressions, in batches bounded by rows and a whole bounded by the clock,
each batch in its own guard. Each function revokes `PUBLIC`, `anon`,
`authenticated` and `service_role` by name before granting.

The first migration runs the owner-only normalization under a table lock. A timeout rolls the migration back. The second migration can leave unreadable addresses and unfinished privacy cleanup for a later pass.
