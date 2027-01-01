## AL-1357 Where a page stands in live and draft menus

| Function                                                    | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_placements_v2(uuid, uuid, uuid)`    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_links_to_page(uuid, uuid, uuid, text[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366866_al1357_menu_places.sql` adds both functions. They require Web Studio editing rights in the current organization and a website of that organization.

`web_studio_menu_placements_v2` returns the ID, purpose and body of each live menu that leads visitors to the selected page, with links to that page marked and page IDs removed. A typed top-level link to a closed fund can still carry its label with an empty address. The reader in `packages/api/src/cms/publish/reads.ts` applies the public website’s display rules and drops that link before reporting the page’s places.

The earlier `web_studio_menu_placements` and its grants don’t change. It answers with menu IDs only, as the release before this one expects, and can be dropped once no running release asks it.

`web_studio_links_to_page` checks up to 500 typed links against the public menu rule and returns the caller’s links to the selected page. Only a matching stored former path is screened for withheld names. A former path with a withheld name gives the same answer as an unknown address. It counts pages that are live or were taken offline by hand. A safety withdrawal leaves no matches.

Rollback drops both functions. An editor that asks for places then says that the check failed.
