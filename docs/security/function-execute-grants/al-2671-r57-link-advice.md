## AL-2671 R57: reserved page addresses and links to the giving list

| Function                                             | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------- | -------- | ----------------------------------- |
| `private.normalize_site_page_path(text)`             | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.link_opens_giving_list(text, text, text[])` | INVOKER  | `postgres` (owner)                  |
| `public.web_studio_release_standing(uuid, uuid[])`   | DEFINER  | `postgres` (owner), `authenticated` |

`20270357352500_al2671_link_advice.sql` replaces the first and the last in place (`CREATE OR REPLACE`), so their owners and grants stay as they were. `private.normalize_site_page_path` reserves two more names, `choose-organization` and `operator`, which the donor app keeps for signing in. `private.link_opens_giving_list` is new: it compares one link with a page path and a list of names it is given, reads no table, and is called only by `public.web_studio_release_standing`. That function still answers only for the request's own organization and only to a caller who holds `web_studio.edit`; its `giving_list_empty` now follows every spelling of a link to the list and is also true while visitors get no home page.
