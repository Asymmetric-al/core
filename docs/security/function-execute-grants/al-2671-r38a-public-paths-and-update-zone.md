## AL-2671 R38a: `/missionaries` as a page and the time zone of public updates

| Function                                            | Security | EXECUTE grantees (exact)                                    |
| --------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `private.normalize_site_page_path(text)`            | INVOKER  | `postgres` (owner), `tenant_guard`                          |
| `private.extract_core_links_from_body(uuid, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard`                          |
| `public.read_public_worker_frame(text, text, uuid)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20270335010000_al2671_r38a_public_paths_and_update_zone.sql` replaces the three functions in place (`CREATE OR REPLACE`), so their owners and grants stay as they were. `missionaries` as one segment becomes a page name, as `give` is, and a link to it is read as a link to that page; anything deeper stays reserved, and `/missionaries/<worker ID>` is still read as a link to that worker. Each update in the worker frame gains the key `time_zone`, the `default_timezone` of the organization the frame belongs to, so an anonymous visitor can read that zone name beside a public update. The frame returns no other column of `public.tenants`.
