## AL-3339 ISM-35 Support Hub recorded replies

| Function                                                                      | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.support_send_reply(uuid, text, text, jsonb, text, text, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270311190000_al3339_support_stored_reply.sql` replaces the function body in place. Recording a local reply preserves waiting, first response and snooze state. The public wrapper, caller checks, ownership and grants remain unchanged.
