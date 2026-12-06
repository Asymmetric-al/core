## Functions added, replaced or dropped by AL-2680 (WP7 piece 4e part 2, the Site's own name and menu)

| Function                                 | Security | EXECUTE grantees (exact)                                    |
| ---------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.read_public_site(text)`          | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `private.normalize_site_page_path(text)` | INVOKER  | `postgres` (owner), `tenant_guard`                          |

Migration `20261225020000_wp7_4e_2_site_reads.sql` adds one `postgres`-owned STABLE definer with an empty search path. `public.read_public_site` returns `(name text, navigation jsonb)` for the home page `public.admit_public_request(p_host, '/')` answers: that page's Site's name and its live English menu, the menu NULL unless the navigation release is servable as a listed page; no row otherwise. The donor app's public layout reads it with the anonymous key when `PUBLIC_RELEASES_ENABLED` is `true`, so it is on `docs/security/anon-definer-allowlist.json` and adds no service-role client site. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting. `private.normalize_site_page_path` is replaced in place (`CREATE OR REPLACE`, so its owner and grants stay as `20261213020000` left them): `give` as one segment and `donate` become page names. The migration also checks that `anon`, and every role `anon` is a member of, holds no privilege on the tables the read reads.
