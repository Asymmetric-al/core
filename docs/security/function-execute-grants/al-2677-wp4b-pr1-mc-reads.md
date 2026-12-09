## Functions changed by AL-2677 (WP4b PR 1, Mission Control reads and CRM notes)

| Function                                                                                   | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `public.current_tenant_shell()`                                                            | DEFINER  | `postgres` (owner), `authenticated`    |
| `public.admin_missionary_directory_rows(integer, integer)`                                 | DEFINER  | `postgres` (owner), `authenticated`    |
| `public.staff_post_authors(uuid[])`                                                        | DEFINER  | `postgres` (owner), `authenticated`    |
| `public.member_care_directory_rows(uuid, uuid, integer)`                                   | DEFINER  | `postgres` (owner), `authenticated`    |
| `tenant_guard.create_crm_note(uuid, uuid, text, text, text, text, text, text, uuid)`       | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `supabase/migrations/20270134010000_wp4b_pr1_mc_reads.sql` adds the three postgres-owned `SECURITY DEFINER` staff readers (`public.current_tenant_shell()`, `public.admin_missionary_directory_rows(integer, integer)`, and `public.staff_post_authors(uuid[])`) with `SET search_path = ''` and `EXECUTE` revoked from `PUBLIC`, `anon`, and `service_role` and granted to `authenticated` only; replaces `public.member_care_directory_rows(uuid, uuid, integer)` to resolve linked profiles through `public.account_links` instead of `missionaries.profile_id` with unchanged grants; and replaces `tenant_guard.create_crm_note(uuid, uuid, text, text, text, text, text, text, uuid)` (owned by `tenant_guard`, `authenticated` only) to lock the tenant via `private.share_lock_tenant` before locking the caller's membership and to match `actor_user_id` on idempotent replay.
