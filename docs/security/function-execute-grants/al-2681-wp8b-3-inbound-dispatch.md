## AL-2681 WP8b inbound dispatch recovery

| Function                                  | Security | EXECUTE grantees (exact) |
| ----------------------------------------- | -------- | ------------------------ |
| `private.link_inbound_dispatch_request()` | INVOKER  | `postgres` (owner)       |

The insert trigger links the initial workflow request to its stored message only when the organization, subject and provider message ID agree. The scheduled reader uses the service role's existing table grant to fetch message identifiers. The trigger preserves the ledger writer's permissions.
