## AL-1357 Where a page stands in live and draft menus

| Function                                                    | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_placements(uuid, uuid, uuid)`       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_links_to_page(uuid, uuid, uuid, text[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357480560_al1357_menu_places.sql` replaces the body of `web_studio_menu_placements`. Its signature, owner and grants stay the same. It still requires Web Studio editing rights in the current organization and a website of that organization.

For each live menu that links to the page and that visitors can see, it now returns the menu ID, its purpose and the menu body after the public reader has removed page IDs and every link visitors don't get. Each remaining link is marked with whether it opens the selected page. Hidden labels never leave the database. Rollback restores the answer that holds menu IDs only. The editor treats that answer as a failed check.

The new `web_studio_links_to_page` requires the same editing rights and website. It checks up to 500 typed links against the public menu rule and returns only those that lead to the selected page and contain no withheld name. It counts pages that are live or were taken offline by hand. A safety withdrawal leaves no matches.

Rollback drops the new function. The recovery check looks for both the live menu's `@.placement == true` filter and the draft lookup function.
