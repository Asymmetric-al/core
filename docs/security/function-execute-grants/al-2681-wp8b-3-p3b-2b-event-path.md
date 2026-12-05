## Functions added or replaced by AL-2681 (WP8b pull request 3, P3b-2b: the event path)

| Function                                          | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------- | -------- | ---------------------------------- |
| `public.mail_delivery_apply_event(jsonb)`         | DEFINER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_sweep(integer, text, text)` | DEFINER  | `postgres` (owner), `service_role` |
| `private.mail_text_without_address(text)`         | INVOKER  | `postgres` (owner)                 |
| `private.email_events_keep_no_address()`          | DEFINER  | `postgres` (owner)                 |
| `private.mail_addresses_scrub(integer)`           | INVOKER  | `postgres` (owner)                 |

`20261218010000_wp8b_3_p3b_2b_event_path.sql` replaces
`public.mail_delivery_apply_event` and `public.mail_delivery_sweep` as
`postgres`-owned definers with an empty search path, so that they write
`private.mail_event_holds`, which no API role may read or write. `apply_event`
takes the organization only from the delivery record that carries the event's
message, whatever its purpose, and holds an event that has no message id, whose
message no record carries, or that is inbound mail the caller could not map to
one organization. It is the one writer of `public.email_suppressions`. `sweep`
also deletes holds received more than 90 days ago, 500 a run. The same file
adds `private.mail_text_without_address`, an immutable invoker that replaces
every address and every link in a text as the gateway's TypeScript rule does,
and `private.email_events_keep_no_address`, the definer row trigger that runs
before every insert and update of `public.email_events`: it drops an insert no
record carries in its organization and empties the address, the clicked link,
the user agent, the network address and the payload. No API role may execute
either.

`20261218010100_wp8b_3_p3b_2b_event_path_contract.sql` adds
`private.mail_addresses_scrub`, an invoker that only its owner runs, to empty
the event rows and the test-send records written before the gateway, at most a
given number of rows a call. It revokes `INSERT`, `UPDATE` and `DELETE` on
`public.email_suppressions` from `service_role`, which keeps `SELECT` for the
consent check. Each function revokes `PUBLIC`, `anon`, `authenticated` and
`service_role` by name before granting.
