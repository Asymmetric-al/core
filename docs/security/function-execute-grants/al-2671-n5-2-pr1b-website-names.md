## Functions replaced by AL-2671 (N5 part 2, pull request 1b, domain commands are limited to website names)

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_domain_verification(uuid, text, uuid, text[], text)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.touch_domain_verification_check(uuid, uuid)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.designate_home(uuid, text)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.start_first_domain_verification(uuid, text, uuid, text[], text, text)`       | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.touch_operator_domain_verification_check(uuid, uuid)`                        | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.record_domain_attachment(uuid, text, text)`                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.designate_first_home(uuid, text, text)`                                      | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.claim_site_domain(uuid, uuid, timestamptz, jsonb)`                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.activate_site_domain(uuid, text, uuid, uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20261214010100_n5_2_website_names_only.sql` replaces each function with CREATE OR REPLACE as its owner, so owner, signature and grants are unchanged. Both first challenges refuse any surfaces but `ARRAY['website']` with 23514; the claim, both TXT checks, attachment, proof recording and activation refuse an older attempt or name that serves other surfaces, or another project, with 23514 before they write. `tenant_guard.designate_home` keeps its admission (`sites.manage` and a fresh proof) and `platform.designate_first_home` keeps `platform.require_operator()`; both then always refuse with 42501. The public wrappers are unchanged.
