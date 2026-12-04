## Functions added, replaced or dropped by AL-2680 (WP7 piece 4c, public admission)

| Function                                                    | Security | EXECUTE grantees (exact)                                    |
| ----------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.admit_public_request(text, text)`                   | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `private.site_release_servable(uuid, uuid[], uuid[], text)` | INVOKER  | `postgres` (owner)                                          |
| `private.normalize_site_page_path(text)`                    | INVOKER  | `postgres` (owner), `tenant_guard`                          |

Migration `20261216010000_wp7_4c_public_admission.sql` adds `public.admit_public_request`, a `postgres`-owned STABLE definer with an empty search path. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting. The donor proxy reads it with the anonymous key on an organization's name when `PUBLIC_RELEASES_ENABLED` is `true`, so it is the sixth entry on `docs/security/anon-definer-allowlist.json` and adds no service-role client site. It adds `private.site_release_servable`, a STABLE invoker predicate that the admission read calls as its owner; it revokes `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`, so no client role may execute it. It replaces `private.normalize_site_page_path` to reserve four more first segments and restates its grants unchanged: owner `postgres`, `PUBLIC`, `anon`, `authenticated` and `service_role` revoked, EXECUTE for `tenant_guard` alone.
