## AL-2687 staff names of restricted workers (FR-124)

| Function                                                                  | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.withheld_member_names(uuid)`                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.admin_comment_authors(uuid[])`                                    | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.support_member_names(uuid, uuid[])`                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.tenant_member_directory(uuid)`                                    | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.tenant_member_directory(uuid, uuid[])`                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.list_agent_connections(uuid, uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.list_agents(uuid, boolean, timestamp with time zone, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366941_al2687_staff_names.sql` makes the six readers name a member whose own record in the organization is restricted or high risk by the public alias, or "Name withheld" without one. Their signatures, callers and grants do not change, and every other member keeps the same name.

`private.withheld_member_names` is new. It gives each login of such a person in one organization with that name. It runs as its caller: `postgres` inside the four `public` readers, which have checked the caller and the organization first, and `tenant_guard` inside the two agent lists, where row security limits it to the organization of the command. No request role can call it. It reads no legal name. `public.reveal_worker_identity` remains the only reader of one.

Migration `20270357366940_al2687_withheld_parties_index.sql` adds the index it uses and no function.
