## AL-2671 refused refund and dispute messages return to the worker

| Function                            | Security | EXECUTE grantees (exact) |
| ----------------------------------- | -------- | ------------------------ |
| `private.return_refused_messages()` | DEFINER  | `postgres` (owner)       |

Migration `20270357366586_al2671_refused_refund_returns.sql` adds the trigger function and seven triggers. They return refused messages to the worker when a dispute, a refund, a staff refund request, a correction or an earlier refused message gives money back to the gift. No role may call the function directly.
