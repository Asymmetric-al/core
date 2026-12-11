## Functions added, replaced or regranted by AL-2671 (engagement privacy and policy hygiene, reactions and comments)

| Function                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------- | -------- | ----------------------------------- |
| `public.get_user_post_interactions(uuid, uuid[])` | INVOKER  | `postgres` (owner), `authenticated` |
| `public.post_comments_for_reader(uuid)`           | DEFINER  | `postgres` (owner), `authenticated` |
| `public.post_comment_authors(uuid)`               | INVOKER  | `postgres` (owner), `authenticated` |
| `authz.post_comment_author_names(uuid)`           | DEFINER  | `postgres` (owner)                  |

Migration `20270158040000_al2671_engagement_privacy.sql` stops a member from learning another member's reactions or a commenter's login id.

- **Reactions.** `public.get_user_post_interactions(uuid, uuid[])` is replaced with its marks unchanged. It reads the caller's own reactions, and answers nothing unless its first argument is the caller, so the argument no longer chooses whose reactions are read. The feed passes the caller's own id, on the caller's token. `authenticated` alone keeps it.
- **Comments.** `public.post_comments_for_reader(uuid)` is new: the comments of an update the request's assignment may read, each with its author's display name and avatar and no login id. It runs as `postgres`, with an empty search path, because the members' read policy on `public.post_comments` is dropped and the names are other people's. `authenticated` alone executes it.
- **The old commenter read.** `public.post_comment_authors(uuid)` keeps its marks and grant and answers no row, because it keyed each commenter by login id. The build before this one calls it until the release promotes the new build. The release after this one drops it.
- **The naming helper.** `authz.post_comment_author_names(uuid)` keeps its body. Only the `postgres`-owned definer above calls it now, so `authenticated` loses `EXECUTE`.

Each change revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting, because a hosted project's default privileges grant those roles by name.
