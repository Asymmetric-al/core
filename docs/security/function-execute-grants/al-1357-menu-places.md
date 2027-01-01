## AL-1357 Where a page stands in live and draft menus

| Function                                                    | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_placements(uuid, uuid, uuid)`       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_links_to_page(uuid, uuid, uuid, text[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366846_al1357_menu_places.sql` replaces the body of `web_studio_menu_placements`. Its signature, owner and grants stay the same. It still requires Web Studio editing rights in the current organization and a website of that organization.

For live menus, the database returns the menu ID, purpose and body with links to the selected page marked and page IDs removed. A typed top-level link to a closed fund can still carry its label with an empty address. The reader in `packages/api/src/cms/publish/reads.ts` applies the public website’s display rules and drops that link before reporting the page’s places. Rollback restores the answer that holds menu IDs only. The editor treats that answer as a failed check.

The new `web_studio_links_to_page` requires the same editing rights and website. It checks up to 500 typed links against the public menu rule and returns the caller’s links to the selected page. Only a matching stored former path is screened for withheld names. A former path with a withheld name gives the same answer as an unknown address. It counts pages that are live or were taken offline by hand. A safety withdrawal leaves no matches.

Rollback drops the new function. The recovery check looks for both the live menu's `@.placement == true` filter and the draft lookup function.
