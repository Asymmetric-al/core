## AL-3339 ISM-23 Support conversation handoff

| Function                                                                        | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.support_move_conversation(uuid, text, text, text, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.support_move_staff_access(uuid, uuid)`                            | INVOKER  | `tenant_guard` (owner)                  |
| `public.support_move_conversation(uuid, text, text, text, boolean, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357369050_al3339_support_move_source.sql` adds a required source inbox to a new signature. The command checks the caller's live assignment and locks the conversation in that tenant. If the inbox still matches, it calls the five-argument command under the same lock. The original signatures keep their grants.

The existing single, bulk and retry commands retain an active Support agent only while the agent has a live staff membership in this organization. They share-lock the matching membership through the move and both history writes. The rollback restores their original assignment checks. No table privileges change.
