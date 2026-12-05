## Functions added, replaced or dropped by AL-2680 (WP7 piece 4d, the public release body read)

| Function                                       | Security | EXECUTE grantees (exact)                                    |
| ---------------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.read_public_release(text, text, uuid)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `private.refuse_site_release_change()`         | INVOKER  | `postgres` (owner)                                          |

Migration `20261217010000_wp7_4d_public_release_read.sql` adds `public.read_public_release`, a `postgres`-owned STABLE definer with an empty search path that returns `(body jsonb)`: the body of the release `public.admit_public_request` answers for that name and path, when it is exactly the asked release ID, and no row otherwise. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting. The donor app's public page reads it with the anonymous key when `PUBLIC_RELEASES_ENABLED` is `true`, so it is the seventh entry on `docs/security/anon-definer-allowlist.json` and adds no service-role client site. It adds `private.refuse_site_release_change`, the trigger function of `site_releases_immutable`, which refuses every update of `public.site_releases`; it revokes `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`, so no client role may execute it.
