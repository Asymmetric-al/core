# Auth package (`@asym/auth`)

**Scope:** Shared Next.js + Supabase auth helpers. Do not copy root `AGENTS.md`.

- Load `docs/ai/skills/supabase/SKILL.md` and `docs/ai/skills/nextjs-supabase-auth/SKILL.md`.
- Follow `docs/ai/rules/backend.md`. Session and cookie work is version-sensitive — read current `@supabase/ssr` and Next.js request-API docs, not memory.
- Fail closed. Do not weaken auth, RLS, or service-role usage from UI or instruction-system work.
- App auth callback routes should re-export package contracts rather than embedding a second client.
- `front-stamp.ts` (`@asym/auth/front-stamp`) owns the signed front stamp: the one implementation, free of Next.js, that `front.ts` re-exports and the assistant's service imports directly. `front.ts` owns the dashboards’ direct-access exceptions and donor front routing by verified host and surface behind `CORE_SERVE_UNDER_PATHS`, including the five assistant routes it forwards under `/admin/eve/v1/` (`docs/adr/0017-front-stamp-module-and-narrow-front-paths.md`).
- `verified-name.ts` owns the dashboards' lookup of the stamped host and the per-surface admission rule; with the switch on, `x-asym-name-tenant` bounds every tenant claim, and the dashboards' own-API calls must send the name's generation (`x-asym-scope-generation` against the trusted `x-asym-name-generation`) or get `generation_mismatch` (`docs/adr/0015-organization-from-the-verified-name.md`). With the switch on, no address carries an organization ID: one row works at the bare path, several staff rows under `/~<sub-role>`, an ID segment or a misplaced sub-role is `404 no-store` before the session (ADR 0015, decisions 21 to 24), and Web Studio's entry carries `role` only while its REST calls and server functions carry the generation (ADR 0006, decisions 20 and 21).
- In `apps/donor`, with the switch on, `lookUpVerifiedNameSurfaces` admits `donor_account` (`active`, home) and `website` (`active`) in one lookup per request, ends the single-organization donor fallback, and refuses absent/invalid names in every app (`docs/adr/0016-donor-organization-from-the-verified-name.md`).
- `donor-account-zone.ts` and `donor-account-name.ts` own the donor account addresses (`<label>.<DONOR_ACCOUNT_ZONE>`). The donor proxy alone writes `x-asym-account-tenant`; it selects the organization and authorizes nothing. With the variable unset, nobody reads it, and the donor proxy answers `503` at a name two or more labels below a Core suffix that no setting names (`docs/adr/0024-the-donor-account-address-names-the-organization.md`).
- `login-mailbox.ts` is the one reader of a signed-in person's email address: a donor login's address at the auth server is generated and must never be shown, mailed or compared. `account-cookies.ts` names the cookies on an organization's own donor address (`docs/adr/0025-a-donor-login-is-known-by-its-mailbox.md`).
- `release-admission.ts` owns the donor proxy's one anonymous admission read (`admit_public_request_v2`) on an organization's name while `PUBLIC_RELEASES_ENABLED` is exactly `true`: the organization comes only from the `host` header, a page is admitted only with its live release, and the release ID the proxy forwards comes only from that read, never from the client. ADR 0016's decision 7 (the home redirect) is superseded and its `home-name.ts` deleted.
- The reasons behind this package's rules are in `docs/adr/` (start at `docs/adr/README.md`). Read the record for a module before you change it. Source carries no comments, so a new decision goes there too. For provider outages, refusals and the test-identity fallback, follow [ADR 0021](docs/adr/0021-staff-session-and-password-proof.md).

## Triggers

- Editing files under `packages/auth/**`

## Workflow

1. Read this file, `docs/ai/rules/backend.md`, and `docs/ai/skills/nextjs-supabase-auth/SKILL.md`.
2. Follow TDD for substantive behavior.

## Checklist

- [ ] Shared auth stays in `packages/auth`
- [ ] Apps re-export rather than duplicating provider logic
