## AL-2671 N2 part 3 PR A — public Site identity and default-off credit

| Function                                                    | Security | EXECUTE grantees (exact)                                    |
| ----------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `tenant_guard.set_site_identity(uuid, uuid, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `public.set_site_identity(uuid, uuid, text, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`                         |
| `tenant_guard.tenant_site_settings_v2(uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `public.tenant_site_settings_v2(uuid)`                      | INVOKER  | `postgres` (owner), `authenticated`                         |
| `tenant_guard.create_site(uuid, text)`                      | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.set_site_status(uuid, uuid, text)`            | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `public.admit_public_request(text, text)`                   | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.read_public_site(text)`                             | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20270116010000_n2_3_public_site_identity.sql` adds the staff identity command, adds the versioned `tenant_site_settings_v2` read while keeping `tenant_site_settings` unchanged for previous builds, trims `footer_credit` from `create_site` and `set_site_status` command replies for rollout compatibility, and expands `public.admit_public_request` and `public.read_public_site` in one transaction.
