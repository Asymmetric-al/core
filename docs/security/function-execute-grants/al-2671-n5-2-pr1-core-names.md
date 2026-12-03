## Functions added by AL-2671 (N5 part 2, pull request 1, sign-in only on names Core controls)

| Function                                    | Security | EXECUTE grantees (exact)                                    |
| ------------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.check_website_hand_off(uuid, text)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20261209010000_n5_2_core_names_hand_off_and_links.sql` adds `public.check_website_hand_off`, a `postgres`-owned STABLE definer with an empty search path. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting. The donor app's `/auth/hand-off` routes read it with the anonymous key, so it is the fifth entry on `docs/security/anon-definer-allowlist.json` and adds no service-role client site.
