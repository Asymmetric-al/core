## AL-2681 RC1-1 current receipt source facts

| Function                                    | Security | EXECUTE grantees (exact) |
| ------------------------------------------- | -------- | ------------------------ |
| `private.current_receipt_source(uuid,uuid)` | INVOKER  | `postgres` (owner)       |

`20270172010000_rc1_1_current_receipt_source.sql` adds an owner-only read for a trusted tenant and posted gift. Only the current, reconciled source decision returns a facts ID and version. File readiness and permission to send require separate checks. The migration exposes no wrapper and changes no existing grants.
