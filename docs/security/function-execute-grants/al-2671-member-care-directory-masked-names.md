## AL-2671 member care directory masks restricted and high-risk workers (foundation review FR-38)

| Function                                                 | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------- | -------- | ----------------------------------- |
| `public.member_care_directory_rows(uuid, uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270261020000_al2671_member_care_directory_masked_names.sql` replaces the function in place as its owner and updates its comment. Its signature, marks and grants do not change, and the migration issues no function grant or revoke. For a worker whose Party is restricted or high-risk, the reader now returns no `first_name`, `last_name` or `full_name` and names the worker through `private.worker_public_name_for`, as `public.admin_missionary_directory_rows` does. The rollback file restores the earlier body and comment with the same grants.
