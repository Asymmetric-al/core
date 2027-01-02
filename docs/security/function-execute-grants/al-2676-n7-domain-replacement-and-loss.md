## Functions added and replaced by AL-2676 (N7, website name replacement and loss)

| Function                                                                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.fence_site_domain(uuid, text, bigint, text, text)`                                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.operator_fence_site_domain(uuid, text, bigint, text, text)`                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.operator_replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb)`                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.fence_site_domain(uuid, text, bigint, text, text)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.fence_site_domain(uuid, text, bigint, text, text)`                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text)`                      | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb)`                     | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.fence_site_domain(uuid, text, bigint, text, text, uuid, uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text, uuid, uuid)`           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_site_domain_fenced()`                                                                     | INVOKER  | `postgres` (owner)                      |
| `private.check_site_domain_evidence()`                                                                  | INVOKER  | `postgres` (owner)                      |
| `private.claim_site_domain(uuid, uuid, timestamptz, jsonb)`                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.save_website_recheck(uuid, bigint, timestamptz, boolean, boolean, boolean, text, timestamptz)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.website_recheck_page(bigint)`                                                                   | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.read_tenant_domain_onboarding(uuid)`                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.read_operator_domain_onboarding(uuid)`                                                        | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270357366970_al2676_n7_domain_replacement_and_loss.sql` adds the first fourteen and replaces the last five with CREATE OR REPLACE as their owner, so their signatures, owners and grants are unchanged. Each `tenant_guard` command needs `sites.manage` and a fresh proof, and asks for the right again after its waits. Each `platform` command starts with `platform.require_operator()` (the operator list and `aal2`), needs a reason, and asks again after its waits. `platform.release_fenced_site_domain` takes the two proofs of removal from the caller: a caller is an operator with a second factor, and Core's own route reads DNS and the hosting provider before it calls. The evidence and the operator are recorded with the release. `public.site_domains` and its generation sequence stay owner-only: no role gains a table privilege.
