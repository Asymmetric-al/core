# ADR-0214: Path 2 Tenant isolation with separate donor logins

**Status:** Accepted; amended 2026-12-02 and 2026-12-28 (Phase 4 A7/A8; Phase 25 IC01/IC02).

This records accepted target intent for AL-504, not implementation, native
qualification, live isolation or activation evidence.

## Context

One supporter may give to multiple organizations. Shared native authentication
must not make those organizations' donor records, claims, contacts or protected
purposes visible to one another. The selected single Supabase project has a
global-unique email constraint; literal separate native credentials for the
same email per Tenant are not a supported promise of this scope.

## Decision

Use Path 2: a shared native credential with complete Tenant data isolation.
Each Tenant owns separate donor records, memberships and claims. No cross-Tenant
linking, merge, dedupe or donor single-view is permitted. The credential
authorizes nothing on its own. Each protected operation resolves the appropriate
trusted Tenant context and independently admits its exact subject, purpose and
current source through Phase 12 and the Phase 3 projection boundary. Record-only
or document grants do not expose history, wallet or lists; neither a profile
role nor an unrelated active hat supplies fallback authority.

Identity surfaces use names Core controls (amended 2026-12-02, see Amendments) and the Tenant Donor Account Brand. Site/default/referrer context cannot select identity or
access, and no donor portal enumerates other Tenants. Shared credential changes
retain the existing Phase 12 security/currentness owner without propagating
contacts or revealing other organizations. Native G01 and exact provider gates
remain independently outstanding, including new email-matching attachments.

## Trade-offs and rejected alternatives

- **Physical per-Tenant Auth via separate Supabase projects:** rejected for this
  scope because project proliferation adds operational and identity complexity
  beyond the settled foundation. A separately authorized future compliance need
  may reconsider physical isolation; this record neither builds nor forbids it.
- **Separate native logins for the same email in one project:** rejected because
  it conflicts with the single-project global email constraint.
- **Shared credential as shared donor authority:** rejected because successful
  authentication proves neither a Tenant claim nor current protected purpose.

Shared credential security requires coordinated currentness while the user
experience remains organization-specific. Application boundaries and database
isolation both need qualification; hidden UI is insufficient.

## Consequences

Future tests must prove cross-Tenant negative cases across public, protected and
privileged paths and show no widening from narrow grants. Host/brand correctness
never replaces authorization. Physical project separation, passkeys and staff
SSO remain future scope, not new foundation requirements.

## Amendments

### 2026-12-02: Identity surfaces stay on Core's own names

The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) supersedes the 2026-11-24 wording of this record, which placed identity surfaces on the organization's designated verified home domain. Path 2 and its isolation rules are unchanged. How a person with donor memberships in several organizations reaches each donor account on Core's names was an open owner question until the next amendment.

### 2026-12-28: Each organization's donor account has its own address

The [owner decision of 28 December 2026](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-28-owner-decision-one-donor-account-address-per-organization) answers that question. Each organization's donor account is served at its own address on a name Core controls, and no page offers a choice between organizations. The address selects the organization; a live donor membership there authorizes. This amendment settles the address only. The next amendment settles the login.

### 2026-12-28: Each donor account has its own login

Owner decision of 28 December 2026: an organization's donor account "should be fully separate and the donor should have totally different logins". This replaces the shared native credential of this record for donor accounts. Each pair of organization and email address has its own native login in the one Supabase project. That login carries a generated address that receives no mail; the donor's email address is kept by Core, unique per organization. The project-wide unique email constraint is therefore kept, not worked around, and the reason given above for rejecting separate logins no longer applies. Password, recovery, session control, address change and profile are local to one organization. Staff and missionary logins are unchanged and stay separate from any donor account of the same person. Tenant data isolation, "the credential authorizes nothing on its own", and "no donor portal enumerates other Tenants" are unchanged. The wanted social entry (A10, IC04) is not dropped by this. The provider attaches one social account to one login only, so native linking cannot serve separate logins; the open decision G01 has to cover this as well.

## Related contracts

- [AL-504 documentation scope](https://github.com/Asymmetric-al/core/issues/504)
- [Current Phase 4 owner PRD](../prds/sitestacker-parity/phase-04-identity-account-claiming-foundation.md)
- [Phase 25 identity contract](../prds/sitestacker-parity/phase-25-donor-dashboard-depth/contracts/identity.md)
- [Active foundation requirements](../../openspec/changes/sitestacker-parity/specs/platform-product-intent/spec.md)
- [Documentation and future implementation tasks](../../openspec/changes/sitestacker-parity/tasks.md#6-phase-4-durable-language--al-504)
- [ADR identity registry](registry.md)
