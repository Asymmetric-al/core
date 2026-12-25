## AL-2671 a follow-up about a monthly gift asks again when something new has happened

| Function                                                                    | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.refresh_recurring_request_task(uuid, uuid, boolean)`               | INVOKER  | `postgres` (owner)                 |
| `private.recurring_group_task(uuid, uuid, text, text, text, text, boolean)` | INVOKER  | `tenant_guard`, `postgres` (owner) |
| `private.recurring_resume_task(uuid, uuid, uuid, text)`                     | INVOKER  | `tenant_guard`, `postgres` (owner) |

Migration `20270357383000_al2671_follow_ups_ask_again.sql` replaces three functions. Each keeps its signature, owner, grants and search path.

`private.refresh_recurring_request_task` opens a dismissed follow-up again when a new attempt of the same request ends unconfirmed. A follow-up that is suppressed stays so.

`private.recurring_group_task` rewrites the open task of a monthly gift when the payment provider reports something else than the task says, and moves the `last_seen_at` of its follow-up, so that an answer to what was read before is refused. The same report again changes nothing.

`private.recurring_resume_task` opens "still paused" again after a dismissal when the donor asked for the restart again and that ended without one. The request that Core repeats once a day leaves the dismissal alone.
