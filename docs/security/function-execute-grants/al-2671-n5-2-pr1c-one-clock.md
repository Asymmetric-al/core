## Functions added or changed by AL-2671 (N5 part 2, pull request 1c, one clock for domain checks)

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.issue_domain_check_start()`                                                    | INVOKER  | `postgres` (owner), `service_role`      |
| `private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.start_domain_verification(uuid, text, uuid, text[], text)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.start_first_domain_verification(uuid, text, uuid, text[], text, text)`       | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_tenant_domain_onboarding(uuid)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.consume_protected_landing(uuid, text, text, bytea, bigint, text, uuid)`  | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20261216010200_n5_2_one_clock.sql` adds `public.issue_domain_check_start()`. It returns the database's own time (`clock_timestamp()`), reads no table and runs with an empty search path. The service client asks it once at the start of every domain check and activation, before any outbound request, and passes that value as the check's observation time. The same migration changes one comparison in `private.record_site_domain_check`: a supplied observation time later than the database's clock at the moment it checks (`clock_timestamp()`) is refused with 23514, with no allowance, where pull request 1b allowed 5 seconds past the transaction's time. The 2 minute floor, the tie rule (a failure wins a tie) and the caps stay. The function keeps its owner, signature and grant; the pull request 1b fragment still records that grant, and this rule replaces the time rule it states.

Migration `20261216010300_n5_2_resume_website_only.sql` makes both first challenges refuse to resume a live attempt whose stored surfaces or project are not those of a website name (23514, "Core serves only website names"), leaving the attempt unchanged. `tenant_guard.start_domain_verification` is replaced as `tenant_guard`, `platform.start_first_domain_verification` as `postgres`; both keep their signatures, owners and grants.

Migration `20261216010400_n5_2_read_refusals_proved.sql` adds `refusals_check` to each name in `tenant_guard.read_tenant_domain_onboarding`: the latest refusals observation stored for the name's tenant, host and current generation, by the order the record and activation use (`observed_at DESC, passed ASC, created_at DESC, ctid DESC`), as its result (`passed` or `failed`) and its time, or null when there is none. It reads `public.site_domain_proof_evidence`, which `tenant_guard` already selects, and is replaced as `tenant_guard` with its signature, owner and grants unchanged.

Migration `20261216010500_n5_2_consume_mapped_name.sql` makes `tenant_guard.consume_protected_landing` refuse a landing unless its surface's mapped Core name is the landing's stored host, as the eight link and landing guards of `20261212010100` do; before, it refused only when the surface had no mapped name. It is replaced as `tenant_guard` with its signature, owner and grants unchanged.
