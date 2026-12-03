## Functions replaced by AL-2681 (WP8d part 2, organization-fund readers and Web Studio rules)

| Function                                                          | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_fund_subject(uuid, uuid)`                      | DEFINER  | `postgres` (owner), `authenticated` |
| `private.check_publish_worker_safety(uuid, uuid[], uuid[], text)` | INVOKER  | `postgres` (owner), `tenant_guard`  |

Migration `20261203020000_wp8d_2_web_studio_fund_rules.sql` replaces both functions in place with `CREATE OR REPLACE`, keeping each signature, owner, security mode and grant from `20261202011100_wp7_3_publish_commands.sql`, so their Contract rows stand unchanged. `public.web_studio_fund_subject` now returns an organization fund's `public_note` as `public_description`, never its `description`, and no row for a closed or hidden organization fund. `private.check_publish_worker_safety` now takes `FOR KEY SHARE` on the organization funds a page names and refuses a closed or hidden one (`fund_closed_or_hidden`).
