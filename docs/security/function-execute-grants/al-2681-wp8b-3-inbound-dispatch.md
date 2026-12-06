## AL-2681 WP8b inbound dispatch recovery

| Function                                  | Security | EXECUTE grantees (exact) |
| ----------------------------------------- | -------- | ------------------------ |
| `private.link_inbound_dispatch_request()` | INVOKER  | `postgres` (owner)       |

In `20261221030000_inbound_dispatch_recovery.sql`, the insert trigger links the initial workflow request only to its own organization and subject, using the original provider key or the immutable row key for a provider ID too long for the ledger. The scheduled reader uses the service role's existing table grant to fetch message identifiers. The trigger preserves the ledger writer's permissions.
