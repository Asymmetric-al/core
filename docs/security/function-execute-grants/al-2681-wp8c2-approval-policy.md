## AL-2681 WP8c2 posted gift approval policy

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.confirm_contribution_change(text, boolean)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.set_contribution_approval_policy(text, text[], text[], text, boolean)`                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_contribution_approval_policy(uuid, text, text[], text[], text, boolean)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.request_contribution_change(uuid, text, jsonb, text, boolean, uuid, boolean)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.decide_contribution_change_request(uuid, text, text, boolean)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.decide_contribution_change_request(uuid, uuid, text, text, boolean)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_contribution_change_approvals(uuid, boolean)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20261231010000_wp8c2_approval_policy.sql` grants signed-in callers access to four wrappers that derive the selected organization and to their guarded implementations. The write commands lock the live assignment and recheck settings, request or approve authority. Refund requests also require refund authority. Reads require staff gift access and request or decision authority. The decision records an answer without executing a gift change. Anonymous and service callers have no execute grant.
