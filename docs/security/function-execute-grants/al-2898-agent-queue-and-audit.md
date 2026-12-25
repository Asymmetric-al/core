## AL-2898 the queue for commands that end a membership, and the agent in the audit log

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.fill_audit_agent()` (trigger)                                                    | INVOKER  | `postgres` (owner)                      |
| `private.hold_agent_work_for_members(uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.hold_agent_work_for_organization(uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.lock_tenant(uuid)`                                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.name_agent_for_audit(uuid, uuid, uuid)`                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.share_agent_work(uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.change_membership_role(uuid, uuid, text, text, boolean, text, timestamptz)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.revoke_membership(uuid, uuid, text)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_assignment_legal_entity(uuid, uuid, text, uuid, boolean, text)`         | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364649_al2898_agent_queue_and_audit.sql` replaces five functions with the same signature, owner and grants. `private.share_agent_work` joins three queues in place of one. `private.lock_tenant` first takes the queue of the organization's row alone, and `tenant_guard.revoke_membership` and `tenant_guard.set_assignment_legal_entity` the queue of the memberships, through two new functions, so a person's command waits for the agents' requests under way and not for a gap between them. `tenant_guard.change_membership_role` locks all the memberships it needs in one step. The migration also adds `private.name_agent_for_audit`, which names the agent, its token and its owner for the rest of a transaction, and the trigger `audit_logs_fill_agent` on `public.audit_logs`, which writes them into every audit row or empties the three columns when no agent is named. `tenant_guard.begin_agent_command` calls `private.name_agent_for_audit`. A trigger needs no EXECUTE to fire, so nobody but its owner has it on `private.fill_audit_agent`.
