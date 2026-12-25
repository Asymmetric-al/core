## AL-2671 R65: two answers about live pages read the links in their text

| Function                                           | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_release_standing(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.site_pages_withdrawn_for_safety()`         | DEFINER  | `postgres` (owner), `authenticated` |

`20270357364344_al2671_link_standing.sql` replaces both in place (`CREATE OR REPLACE`), so signatures, columns, owners and grants stay as they were. Each still answers only for the request's own organization, and only to staff with the capability it asked for before. `subject_giving_off` is now also true when a checkout link on the page names a person or a fund that checkout takes no gift for; `safety_hold_lifted` also asks about the workers and funds the text links to today. Neither returns a link, a name or an account.
