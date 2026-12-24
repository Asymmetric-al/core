## AL-2145 the resource library

| Function                                                                                    | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.workspace_resource_command_used(uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workspace_resource_content_problem(jsonb, boolean)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workspace_resource_key(text)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workspace_resource_link_host(text)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.workspace_resource_standing(uuid, uuid)`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.publish_workspace_resource(uuid, uuid, bigint, boolean, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_offered_resource(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_offered_resources(uuid, text, text, text, uuid, integer)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_workspace_resource(uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_workspace_resources(uuid, text, text, uuid, integer)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_workspace_resource_draft(uuid, uuid, jsonb, bigint, uuid)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.withdraw_workspace_resource(uuid, uuid, uuid, uuid)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.hold_workspace_resources(tenant_guard.command_context)`                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.publish_workspace_resource(uuid, uuid, bigint, boolean, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_offered_resource(uuid, uuid)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_offered_resources(uuid, text, text, text, uuid, integer)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_workspace_resource(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_workspace_resources(uuid, text, text, uuid, integer)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_workspace_resource_draft(uuid, uuid, jsonb, bigint, uuid)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.withdraw_workspace_resource(uuid, uuid, uuid, uuid)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `authz.assignment_capabilities(uuid)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357296000_al2145_resource_library.sql` adds seven guarded human commands with their `public` wrappers. `read_workspace_resources` and `read_workspace_resource` need `workspace_resources.manage` and write nothing. `save_workspace_resource_draft`, `publish_workspace_resource` and `withdraw_workspace_resource` need the same capability and check it again under the library's lock. `read_offered_resources` and `read_offered_resource` answer only a missionary of the same organization, from the current publications offered to missionaries, and write nothing.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with `workspace_resources.manage` added to `tenant_administration`; its marks, owner and grants are unchanged.
