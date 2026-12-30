## AL-1357 Preview of a saved menu

| Function                                            | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_menu_preview(uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357480580_al1357_menu_preview.sql` adds this read. It requires Web Studio editing rights in the current organization and a website of that organization. It takes one menu and returns the website's name, its live address and the links that visitors would get. The links come from the same private functions as the public website, which keep their grants. The read stores nothing and does not decide whether the menu may be published. Rollback removes the function.
