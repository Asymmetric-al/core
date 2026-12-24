## AL-2671 R37b: the live pages a worker restriction takes down

| Function                                                                       | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------ | -------- | ----------------------------------- |
| `private.restriction_rises(text, boolean, text, boolean)`                      | INVOKER  | `postgres` (owner)                  |
| `private.withheld_folded_names_as_if(uuid, uuid[], uuid, text, text, boolean)` | DEFINER  | `postgres` (owner)                  |
| `private.withheld_folded_names_for_parties(uuid, uuid[])`                      | DEFINER  | `postgres` (owner)                  |
| `private.judge_live_site_heads(uuid, uuid[], text[])`                          | DEFINER  | `postgres` (owner)                  |
| `private.withdraw_site_releases_for_parties(uuid, uuid[], boolean)`            | DEFINER  | `postgres` (owner)                  |
| `private.withdraw_restricted_site_releases()`                                  | DEFINER  | `postgres` (owner)                  |
| `private.screened_release_labels(uuid, uuid, uuid[])`                          | DEFINER  | `postgres` (owner)                  |
| `public.preview_worker_restriction(uuid, text, text, boolean)`                 | DEFINER  | `postgres` (owner), `authenticated` |
| `public.worker_withdrawn_pages(uuid)`                                          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.site_pages_withdrawn_for_safety()`                                     | DEFINER  | `postgres` (owner), `authenticated` |

`20270357348200_al2671_restriction_pages.sql` replaces the name reader, the withdrawal and its Party trigger function in place, keeping their owners and grants, and adds the other seven. The first two `public` functions answer only a caller who holds `safety.restrict_publication`, the third only one who holds `web_studio.edit` or `web_studio.publish` (`42501` otherwise), each for the request's selected organization. The first two return a page's title and address, both NULL when they carry the legal name of that worker or of any worker now restricted. The third returns document IDs, a date and whether worker safety still holds back the text that was live, and names no worker, title or reason. The table they read, `private.site_release_withdrawals`, has row security forced, no policy and no grant to any role.
