## AL-1356 Two menus on each website

| Function                                                                                                                                                                     | Security | EXECUTE grantees (exact)                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)` | DEFINER  | `tenant_guard` (owner), `service_role`                      |
| `private.extract_screened_entries(text, text, jsonb)`                                                                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`                          |
| `private.menu_link_page(public.site_releases, jsonb)`                                                                                                                        | INVOKER  | `postgres` (owner)                                          |
| `private.public_menu_link(public.site_releases, jsonb)`                                                                                                                      | INVOKER  | `postgres` (owner)                                          |
| `private.public_menu_body(public.site_releases, jsonb)`                                                                                                                      | INVOKER  | `postgres` (owner)                                          |
| `private.public_site_body(public.site_releases)`                                                                                                                             | INVOKER  | `postgres` (owner)                                          |
| `public.read_public_site(text)`                                                                                                                                              | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.web_studio_menu_placements(uuid, uuid, uuid)`                                                                                                                        | DEFINER  | `postgres` (owner), `authenticated`                         |
| `public.web_studio_release_standing(uuid, uuid[])`                                                                                                                           | DEFINER  | `postgres` (owner), `authenticated`                         |

Migration `20270357480480_al1356_two_menus.sql` preserves existing signatures and grants. Only the site reader's owner needs the three new helpers that find the page behind a link, filter links and remove page IDs. The standing check uses the public request decision for the active addresses of each website. Rollback removes these helpers after restoring the original functions.

The placement read requires Web Studio editing rights in the current organization. It returns only the IDs of menus that include the page on the selected website and that visitors can see. It returns no release bodies.
