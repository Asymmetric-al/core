## AL-1355 old addresses · Following a moved page

| Function                                     | Security | EXECUTE grantees (exact)                                    |
| -------------------------------------------- | -------- | ----------------------------------------------------------- |
| `private.check_site_page_address()`          | DEFINER  | `postgres` (owner)                                          |
| `private.record_site_page_address()`         | DEFINER  | `postgres` (owner)                                          |
| `public.read_public_old_address(text, text)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20270357480380_al1355_site_page_addresses.sql` reserves English paths when page heads go live. Only the head triggers write the private book. The public read verifies the website, screens the old address and checks admission and reach for the current release. A match returns only the current path, Site ID and host generation.
