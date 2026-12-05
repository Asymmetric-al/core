## Functions added or changed by AL-2681 (WP8b pull request 3, P3: the mail gateway)

| Function                                                          | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.mail_delivery_open(uuid, jsonb)`                          | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text)` | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_settle(uuid, uuid, text, text, text, text)` | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_apply_event(jsonb)`                         | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_sweep(integer, text, text)`                 | INVOKER  | `postgres` (owner), `service_role` |
| `public.mail_delivery_repair(uuid, text, text, uuid)`             | INVOKER  | `postgres` (owner), `service_role` |

`20261211010000_wp8b_3_p3_mail_gateway.sql` adds the six functions through
which the mail gateway writes its delivery records in
`public.email_send_logs`. They run as the caller, and only `service_role` may
execute them: the server's mail code calls them with the admin client, and the
table stays revoked from `anon` and `authenticated`. `open` commits one record
per submission before the provider is called, and checks that the gift, the
receipt snapshot and the donor it names belong to the organization named.
`claim` lets one caller submit a record, and applies the consent the caller
decided afresh: a refusal makes no call (coordinator ruling W8-R42). `settle`
stores the provider's answer and moves the gift's receipt status in the same
transaction. `apply_event` attaches a signed provider event to its record by
message id, in the record's organization. `sweep` makes records left in
submission past 23 hours unknown and lists the work the mail schedule may take
up, of the purpose and source kind it names. `repair` sets a gift to sent from its latest sent record. The migration
revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before
granting. No grant on any existing table changes.
