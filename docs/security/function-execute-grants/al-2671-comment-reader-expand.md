## AL-2671 comment reader expansion

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.post_comments_for_reader(uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

`20270158000000_al2671_comment_reader_expand.sql` adds a stable reader with an empty
search path. It requires a live request assignment, the same tenant on the
post and comment, and `private.caller_can_read_post` for the caller. Only the
definer joins the comment to `authz.post_comment_author_names` by login.
It returns the display name and avatar with the comment, never the login key.
The migration revokes the default grants from `PUBLIC`, `anon`,
`authenticated` and `service_role` before granting execution to `authenticated`.

Expansion leaves the existing table policies and both older naming functions'
grants intact for application rollback. The [release gate](../../ops/release-job.md#member-comments-al-2671)
tracks the remaining exposure until contract.
