## Functions dropped or regranted by AL-2671 (engagement privacy and policy hygiene)

| Function                                          | Security | EXECUTE grantees (exact)                           |
| ------------------------------------------------- | -------- | -------------------------------------------------- |
| `public.increment_post_like_count(uuid)`          | INVOKER  | none (dropped)                                     |
| `public.decrement_post_like_count(uuid)`          | INVOKER  | none (dropped)                                     |
| `public.increment_post_prayer_count(uuid)`        | INVOKER  | none (dropped)                                     |
| `public.decrement_post_prayer_count(uuid)`        | INVOKER  | none (dropped)                                     |
| `public.increment_post_fire_count(uuid)`          | INVOKER  | none (dropped)                                     |
| `public.decrement_post_fire_count(uuid)`          | INVOKER  | none (dropped)                                     |
| `public.increment_post_comment_count(uuid)`       | INVOKER  | none (dropped)                                     |
| `public.assert_amount_columns_multiple_of_100()`  | INVOKER  | none (dropped)                                     |
| `public.get_user_post_interactions(uuid, uuid[])` | INVOKER  | `postgres` (owner), `authenticated`                |
| `public.normalize_email(text)`                    | INVOKER  | `postgres` (owner), `service_role`, `tenant_guard` |
| `public.set_support_workspace_updated_at()`       | INVOKER  | `postgres` (owner)                                 |
| `public.set_support_hub_updated_at()`             | INVOKER  | `postgres` (owner)                                 |
| `public.set_pdf_template_native_updated_at()`     | INVOKER  | `postgres` (owner)                                 |
| `public.set_workflow_dispatch_updated_at()`       | INVOKER  | `postgres` (owner)                                 |

Migration `20270158020000_al2671_public_function_execute.sql` leaves no function in `public` that `PUBLIC` may execute. Fourteen kept the default ACL, so `anon` could call them.

- **Dropped.** The seven post counters of the first schema and its one-off amount check have no caller: no trigger, generated column, policy, function body, application code or script names them, and `public.react_to_ministry_update` keeps the counters itself. They are dropped without `CASCADE`.
- **Feed interactions.** The feed reads `public.get_user_post_interactions` on the reader's own token, so `authenticated` alone keeps it.
- **Email key.** The `email_normalized` generated columns on `donors`, `account_claim_requests`, `legacy_account_invitations` and `membership_invitations` are evaluated as the role that writes the row, and only `service_role` and `tenant_guard` write those rows; `tenant_guard` commands call it as `tenant_guard`, and the consent route calls it with the service key. Every other function that calls it is a `postgres`-owned definer.
- **Trigger functions.** The four `updated_at` trigger functions need no grant: a trigger fires without an `EXECUTE` check on its function.

Each change revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting, because a hosted project's default privileges grant those roles by name.
