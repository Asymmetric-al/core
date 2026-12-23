## AL-2147 the starting guide

| Function                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.workspace_guide_content_problem(jsonb, boolean)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workspace_guide_standing(uuid)`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.hold_workspace_guide(tenant_guard.command_context)`    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_workspace_guide(uuid)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_workspace_guide_draft(uuid, jsonb, bigint, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.publish_workspace_guide(uuid, bigint, uuid, uuid)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.disable_workspace_guide(uuid, bigint, uuid, uuid)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_offered_starting_guide(uuid)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_workspace_guide(uuid)`                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_workspace_guide_draft(uuid, jsonb, bigint, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.publish_workspace_guide(uuid, bigint, uuid, uuid)`           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.disable_workspace_guide(uuid, bigint, uuid, uuid)`           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_offered_starting_guide(uuid)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270312005000_al2147_starting_guide.sql` adds five guarded human commands with their `public` wrappers. `read_workspace_guide` needs `workspace_guide.manage` and writes nothing. `save_workspace_guide_draft`, `publish_workspace_guide` and `disable_workspace_guide` need the same capability and check it again under the guide's lock. `read_offered_starting_guide` answers only a missionary of the same organization, with the offered release or "not offered", and writes nothing.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with `workspace_guide.manage` added to `tenant_administration`; its marks, owner and grants are unchanged.
