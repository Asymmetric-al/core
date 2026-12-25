## AL-2898 the queue for commands that end a membership, and the agent in the audit log

| Function                                                                          | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.fill_audit_agent()` (trigger)                                            | INVOKER  | `postgres` (owner)                      |
| `private.lock_tenant(uuid)`                                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.name_agent_for_audit(uuid, uuid, uuid)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.revoke_membership(uuid, uuid, text)`                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_assignment_legal_entity(uuid, uuid, text, uuid, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364649_al2898_agent_queue_and_audit.sql` replaces three functions with the same signature, owner and grants: each first takes the `agent_work` queue of its organization alone, so a person's command waits for the agents' requests under way and not for a gap between them. It adds `private.name_agent_for_audit`, which names the agent, its token and its owner for the rest of a transaction, and the trigger `audit_logs_fill_agent` on `public.audit_logs`, which writes them into every audit row or empties the three columns when no agent is named. Nothing calls `private.name_agent_for_audit` yet. A trigger needs no EXECUTE to fire, so nobody but its owner has it on `private.fill_audit_agent`.
