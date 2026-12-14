## AL-2681 retire the contributions.retry_crm_post capability

| Function                              | Security | EXECUTE grantees (exact)           |
| ------------------------------------- | -------- | ---------------------------------- |
| `authz.assignment_capabilities(uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270185010000_al2681_retire_retry_crm_post_capability.sql`
replaces `authz.assignment_capabilities(uuid)` whole, without the two rows
that gave `staff_finance` and `contribution_admin`
`contributions.retry_crm_post`, so no assignment holds it, as
`packages/auth/capabilities/bundles.ts` now reads. Twenty CRM is retired
(ADR-0001), and the only actions that asked for the capability are refused
before any write. Every mark is restated from the catalog of a fresh replay
(`sql`, `STABLE`, `PARALLEL SAFE`, `SECURITY INVOKER`, `search_path ''`), and
the function stays `postgres`-owned with EXECUTE for `tenant_guard` alone:
`PUBLIC`, `anon`, `authenticated` and `service_role` are revoked by name
before the guard's grant is restated, and none of them held it before. The
`authz` SECURITY DEFINER count stays 13. No row changes.
