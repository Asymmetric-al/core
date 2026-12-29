## AL-1354 · Public page breadcrumb trail

| Function                                    | Security | EXECUTE grantees (exact)                                    |
| ------------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.read_public_page_trail(text, text)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

The migration `20270357480500_al1354_public_page_trail.sql` adds the anonymous public breadcrumb trail reader for nested English pages. It verifies the host through `public.admit_public_request_v2(p_host, NULL)`, checks that every returned ancestor is a live, listed, servable ordinary page via `private.site_release_servable`, and screens each ancestor's path and title with `private.screen_publish_withheld_names`. It returns only the ordered `(path, title)` pairs and grants no direct table access.
