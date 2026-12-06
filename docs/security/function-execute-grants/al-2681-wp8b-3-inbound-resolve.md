## AL-2681 WP8b inbound mail ownership

| Function                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------- | -------- | ---------------------------------- |
| `public.mail_inbound_store(jsonb)`  | DEFINER  | `postgres` (owner), `service_role` |
| `private.mail_inbound_domain(text)` | INVOKER  | `postgres` (owner)                 |

`20261221020000_inbound_mail_organization.sql` preserves the store’s service-only grant. The service role retains SELECT for workflow reads and UPDATE for processing results. Only the owner can create or delete rows directly. The store matches the recipient and sender domains against current provider proof in one database snapshot. A webhook replay returns the original message and organization. A recovery also requires the requesting organization's current saved connection and sole matching proof. Other organizations' messages produce no writes or dispatch. The owner-only helper extracts the domain of one readable mailbox.
