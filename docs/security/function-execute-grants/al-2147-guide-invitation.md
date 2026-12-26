## AL-2147 the Home invitation to the starting guide

| Function                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.starting_guide_invitation_hidden(uuid)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_starting_guide_invitation_hidden(uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.starting_guide_invitation_hidden(uuid)`                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_starting_guide_invitation_hidden(uuid, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357422300_al2147_guide_invitation.sql` adds two guarded human commands with their `public` wrappers. A missionary reads and changes whether Home invites them to the starting guide in the organization of the request. Both name the person from the session and take no person argument. The choice is one row of `private.hidden_guide_invitations`, which holds the organization and the person and nothing else; only `tenant_guard` reaches the table, and its policy admits only the caller's own row. Neither command writes an audit entry, because the choice is a presentation preference and not evidence of use (AC28-C41-03).
