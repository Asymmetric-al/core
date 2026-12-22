## AL-3339 ISM-03 — Fund availability on a live page

| Function                                                    | Security | EXECUTE grantees (exact)                                    |
| ----------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `private.site_release_servable(uuid, uuid[], uuid[], text)` | INVOKER  | `postgres` (owner)                                          |
| `private.unavailable_site_funds(public.site_releases)`      | INVOKER  | `postgres` (owner)                                          |
| `private.public_site_body(public.site_releases)`            | INVOKER  | `postgres` (owner)                                          |
| `public.admit_public_request_v2(text, text)`                | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.read_public_project_frame(text, text, uuid)`        | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.read_public_release(text, text, uuid)`              | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.read_public_site(text)`                             | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `public.web_studio_release_fund_unavailable(uuid, uuid)`    | DEFINER  | `postgres` (owner), `authenticated`                         |

`20270311070000_al3339_live_page_fund_availability.sql` keeps otherwise eligible releases public when an organization closes or hides a fund. The existing anonymous readers suppress that fund’s frame and checkout links. Publication and checkout retain their own checks. Only an editor with `web_studio.edit` in the current tenant can detect an unavailable fund on a live release. The new authenticated read returns a boolean and grants no access to the underlying tables.
