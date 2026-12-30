## AL-1357 Where a page stands in the live menus

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_placements(uuid, uuid, uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357480560_al1357_menu_places.sql` replaces the body of this function. Its signature, owner and grants stay the same. It still requires Web Studio editing rights in the current organization and a website of that organization.

For each live menu that links to the page and that visitors can see, it now returns the menu ID, its purpose and the menu body after the public reader has removed page IDs and every link visitors don't get. Each remaining link is marked with whether it opens the selected page. Hidden labels never leave the database. Rollback restores the answer that holds menu IDs only. The editor treats that answer as a failed check.
