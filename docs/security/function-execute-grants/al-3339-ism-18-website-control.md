## AL-3339 ISM-18 — Renew control before website activation

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.claim_site_domain(uuid, uuid, timestamptz, jsonb)`                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_tenant_domain_onboarding(uuid)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270301010000_al3339_renew_website_control.sql` retains all three signatures, owners and grants. Staff see **Start again** for an expired challenge on an unactivated website. A new staff TXT check can renew the same tenant, Site, environment, host, surfaces and project under the existing host lock. The worker consumes the challenge and records the renewal without releasing the name or changing its generation. The operator must confirm attachment again, then routing, HTTPS and refusal checks must pass again. The ordinary seven-day expiry, ten-minute proof window, sender check and staff activation still apply.

A control recheck carries the ID of the attempt whose TXT digest it checked. After renewal the database refuses a different or missing ID, including a late answer from the previous build. A first claim still accepts a check from that build. A rollback must retain the attempt check for renewed names and preserve their history.
