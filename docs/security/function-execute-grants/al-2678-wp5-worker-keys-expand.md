## AL-2678 WP5 worker-keys expand

| Function                                                                   | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.write_missionary_task(uuid, text, uuid, jsonb)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb)`    | INVOKER  | `postgres` (owner), `service_role`      |
| `public.post_author_public_name(public.posts)`                             | DEFINER  | `postgres` (owner), `service_role`      |
| `public.staff_post_authors(uuid[])`                                        | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270176010000_wp5_worker_keys_expand.sql` (with `donors_assignment_fkey`
validated in `20270176020000_wp5_worker_keys_validate.sql`) ends trigger-based
worker-key derivation on `donors`, `posts`, `follows`, `follower_requests`, and
`missionary_tasks`. It drops the fourteen derive/re-derive triggers and the four
owner-only `private` derive-family functions (`private.derive_ministry_assignment_id()`,
`private.rederive_ministry_assignment_children()`,
`private.repair_ministry_assignment_ids()`, and
`private.ministry_assignment_key_report()`), grants `INSERT (ministry_assignment_id)`
on `public.donors` to `tenant_guard`, and replaces the five functions in the table
above in place with unchanged signatures, owners, security modes, volatility/parallel
marks, empty `search_path`, and `EXECUTE` grantees so every live writer writes
`ministry_assignment_id` directly alongside `missionary_id` (preserving Release 10
compatibility for `public.missionary_workspace_task_write`) and both post-author
readers read `ministry_assignment_id` directly.
