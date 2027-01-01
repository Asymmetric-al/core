## AL-2671 refused refund and dispute messages return to the worker

| Function                                                   | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------- | -------- | -------------------------------------- |
| `private.return_refused_messages()`                        | DEFINER  | `postgres` (owner)                     |
| `tenant_guard.return_blocked_attempt(uuid, uuid, integer)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.reduce_deferred_refund(uuid, integer)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.reduce_deferred_dispute(uuid, integer)`            | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270357366593_al2671_refused_refund_returns.sql` adds the trigger function and seven triggers. They return refused messages to the worker when a dispute, a refund, a staff refund request, a correction or an earlier refused message gives money back to the gift. No role may call the trigger function directly.

`tenant_guard.return_blocked_attempt` gives a refund or dispute message its attempt back when its reduction met a lock. `public.reduce_deferred_refund` and `public.reduce_deferred_dispute` call it as the worker's role; the migration replaces those two functions and leaves their grants as they were. It changes only a message that is still claimed with the given attempt, and only its attempts, due time and outcome. From the hundredth attempt on it gives nothing back: the lock error reaches the worker, and the message ends with a person like any other that used its attempts.
