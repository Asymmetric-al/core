## AL-1357 Preview of a saved menu

| Function                                                       | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_preview(uuid, uuid, jsonb)`            | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_page_links(uuid, uuid, text[], uuid, uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366867_al1357_menu_preview.sql` adds this read. It requires Web Studio editing rights in the current organization and a website of that organization. It takes one menu and returns the website's name, its live address and the links that visitors would get. The links come from the same private functions as the public website, which keep their grants. The read stores nothing and does not decide whether the menu may be published.

The same migration changes one condition of `web_studio_page_links`, which finds the live page behind an address that its page has left. It answered only people with publishing rights, so the preview of a menu with such an address failed for people who may only edit. It now answers people with editing rights too. Every other check stays, as do its owner and grants.

Rollback removes the preview and lets the lookup answer publishers only.
