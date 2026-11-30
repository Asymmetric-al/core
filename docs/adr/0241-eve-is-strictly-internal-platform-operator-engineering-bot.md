# ADR-0241: Product Eve is strictly an internal Asym platform-operator engineering bot

**Status:** Accepted (2026-11-30 founder ruling). Records target product and architectural intent across `eve-autonomous-operations`, `platform-boundaries`, and `packages/eve-runtime`; does not claim runtime implementation or remediation. Tracking issue: [AL-2910](https://github.com/Asymmetric-al/core/issues/2910).

## Context

Product Eve (`packages/eve-runtime`, `packages/api/src/eve`, `apps/admin/app/eve`) evolved as an internal `Asymmetric-al/core` engineering, CI/PR, and platform-health operations bot wired to a single global Vercel AI Gateway model policy and tenant-unscoped governance tables (`public.eve_governance_state` keyed by `id = 'global'`, `public.eve_run_summaries`).

However, earlier slices (`ADR-0027`, `ADR-0028`, `ADR-0029` Eve global panel, `ADR-0038`) also mounted `<EveGlobalPanel />` across Mission Control (`apps/admin/app/mc-shell.tsx`) and linked `/settings/eve` inside tenant Mission Control Settings gated on `tenantAdministrator` (`isTenantAdministrator(auth)`), with `POST /api/admin/eve/launch-readiness` exempting `emergency_off` from `isPlatformOperator()`.

That split-brain posture creates both live multi-tenant security defects (customer tenant admins reading global runs/policies and triggering global emergency-off) and a three-way architectural collision with:

1. `ADR-0099` (purpose-routed Tenant BYOK AI for in-app features),
2. `ADR-0228` (`authz.platform_operators`) and `adopt-tenant-owned-domains` Ruling 4 (Asym operator tools live only on Asym's internal operations host, never on tenant domains), and
3. `ADR-0240` (Agents as First-Class Users via tenant-owned Remote MCP Server, `asym` CLI, and risk-tiered configurable autonomy).

## Decision

1. **Eve is strictly an internal Asym platform-operator engineering bot — nothing tenant-facing.**
   - Eve MUST NOT be mounted inside tenant Mission Control, tenant Web Studio, Donor Portal, or Missionary Workspace.
   - `<EveGlobalPanel />`, `/settings/eve`, and any Eve navigation/tile entries in tenant Mission Control MUST be removed from tenant-facing surfaces and restricted exclusively to Asym's internal operations host (`adopt-tenant-owned-domains` Ruling 4).
2. **All Eve APIs, governance state, and kill switches require `authz.platform_operators` (`ADR-0228`).**
   - Every `/api/admin/eve/*` endpoint — including `governance`, `model-policy`, engineering monitors, approvals, and `launch-readiness` (`emergency_off` included, with zero `tenantAdministrator` exemption) — MUST enforce verified `authz.platform_operators` identity with MFA.
   - `tenantAdministrator` grants zero read or write access to Eve governance state, run summaries, model policies, or release switches.
3. **Tenant-facing AI belongs exclusively to `ADR-0099` and `ADR-0240`.**
   - In-app tenant AI capabilities use Tenant BYOK / provider-sanctioned commercial OAuth under `ADR-0099`.
   - External and autonomous tenant agents connect through each organization's own domain (`https://<tenant-home-domain>/api/mcp` and `asym` CLI) under `ADR-0240`.
   - Eve never acts as a customer-tenant assistant, never reads customer CRM/financial/care records by ambient privilege, and never competes with `ADR-0240`'s canonical command/projection spine.

## Supersession and Amendments

- Supersedes the tenant Mission Control mount and `tenantAdministrator` access clauses of [ADR-0029 — Mount Eve as a data-minimizing global admin panel](./0029-eve-admin-mount-global-panel.md), [ADR-0027 — Bind Eve sessions to verified admin or service identity](./0027-eve-admin-auth-session-ownership.md), [ADR-0028 — Make the Eve admin workspace operations-first](./0028-eve-admin-workspace-operations-shell.md), and [ADR-0038 — Gate Eve activation with immutable target-bound evidence](./0038-eve-final-launch-readiness.md).
- Preserves Eve's spec-first governance, disabled-by-default release switch, sandboxed engineering worker, protected-area merge blocks, and operator audit invariants for Asym internal operations.

## Consequences

- Closes the live cross-tenant Eve read leak and global `emergency_off` kill-switch defect once [AL-2910](https://github.com/Asymmetric-al/core/issues/2910) lands.
- Eliminates all architectural overlap between internal engineering automation (Eve) and customer-facing AI (`ADR-0099` + `ADR-0240`).
- Aligns Eve's host and identity boundaries 100% with `ADR-0228` and `adopt-tenant-owned-domains` Ruling 4.

## Related Decisions

- [ADR-0099 — Claim-level expense truth and purpose-routed tenant AI](./0099-claim-level-expense-truth-and-purpose-routed-tenant-ai.md)
- [ADR-0228 — Platform operators, the one script that lists them, and support grants](./0228-platform-operators-and-support-grants.md)
- [ADR-0240 — Agents as First-Class Users](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
- Canonical OpenSpec: `openspec/specs/eve-autonomous-operations/spec.md`, `openspec/specs/platform-boundaries/spec.md`
