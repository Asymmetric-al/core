## AL-2677 Colleague directory: a withheld colleague's login

| Function                                               | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------ | -------- | ----------------------------------- |
| `public.missionary_tenant_directory(integer, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `supabase/migrations/20270151020000_al2677_colleague_directory_withheld_login.sql` is expand-only. It replaces `public.missionary_tenant_directory(integer, integer)` in place with the same signature, owner, grants and marks (STABLE, PARALLEL UNSAFE, SECURITY DEFINER, `search_path = ''`). The `linked_user_id` column, the login linked to a worker's Party, is NULL for a worker that `public.worker_is_publishable(public.missionaries)` does not pass (its Party is `do_not_publish`, its security level is restricted or high risk, or it has no Party row); every other column and row is as before. The function's owner, `postgres`, executes the predicate, so the predicate's grants (`postgres` and `service_role` only) do not change. `supabase/migrations/rollback_20270151020000_al2677_colleague_directory_withheld_login.sql` restores the 20270138010000 definition. No standing function's EXECUTE grants changed.
