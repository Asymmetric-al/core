# ADR-0244: Managed verified-domain email sending alongside BYO-Resend, and native mobile for Phase 39 field offline

**Status:** Accepted (2026-11-30 founder rulings). Amends [ADR-0029 — Tenant-owned Resend and composed delivery identities](./0029-tenant-owned-resend-and-composed-delivery-identities.md) and reconciles Phase 39 (`field-first-ux`) with `adopt-tenant-owned-domains` Ruling 1 Control #4. Records target product and architectural intent; does not claim runtime implementation. Tracking issue: [AL-2913](https://github.com/Asymmetric-al/core/issues/2913).

## Context

Two practical production and onboarding constraints needed reconciliation before onboarding new ministries:

1. **Day-1 email onboarding cliff (`ADR-0029`):** Requiring every small ministry to create and pay for its own Resend vendor account, manually configure DNS inside Resend, generate a send-only API key, and wire a signed webhook before sending a single donation receipt, password reset, or Epistle-style partner invite (`ADR-0242`) creates severe onboarding friction.
2. **Phase 39 browser PWA vs. Ruling 1 Control #4:** `adopt-tenant-owned-domains` Ruling 1 Control #4 explicitly **refuses service workers** on `ministry.org` so XSS on the website/admin origin, shared as the rulings stood on 2026-11-30, can never persist via a service worker. Furthermore, iOS Safari evicts browser PWA storage after 7 days of inactivity and provides no hardware keychain for restricted-country device seizure protection.

## Decision

### 1. Managed Verified-Domain Email Option + Optional BYO-Resend (Amends `ADR-0029`)

Core preserves **100% tenant-owned sending domains (`ministry.org`)** — never sending tenant mail from an `asymmetric.al` address — while supporting two clean transport provisioning modes over the same Phase 6/17 communication spine:

1. **Asym-Managed Verified-Domain Sending (default fast-start onboarding path):**
   - During onboarding, Core automatically provisions the organization's verified sending domain (`ministry.org` or a tenant-owned mail subdomain such as `mail.ministry.org`) through Asym's Resend API integration once DNS records (SPF/DKIM/DMARC) verify.
   - Ministries can send gift receipts, account/password links, system notices, and Epistle-style partner invites on Day 1 without opening a separate Resend vendor account.
   - **Mandatory tenant reputation & isolation controls:** Per-tenant verified domains, per-tenant webhook correlation (`tenant_id` scoped), per-tenant sending quotas/metering (linked to Phase 45 SaaS billing), and automated per-tenant bounce/complaint circuit breakers so one tenant's poor list hygiene pauses only that tenant's managed sending without impairing other organizations.
   - Platform-scoped Asym operator email remains strictly isolated on its separate `platform_scope_id` connection and can never act as an unverified fallback for tenant mail.
2. **Bring-Your-Own Resend (BYO-Resend — optional, fully preserved):**
   - Organizations that prefer their own Resend account, dedicated IP, region, or vendor billing continue to connect their own send-only API key and signed webhook per `ADR-0029`.
   - Switching cleanly between Asym-managed sending and BYO-Resend creates a new immutable connection revision without mutating historical prepared messages or resetting consent/suppression truth.

### 2. Online-First Web (Zero Service Workers) + Thin Native Mobile App for True Offline (Phase 39)

1. **Web surfaces on `ministry.org` and on Core's own names remain strictly online-first with zero service workers:**
   - Honors `adopt-tenant-owned-domains` Ruling 1 Control #4 unconditionally — no browser service worker or persistent browser PWA cache on `ministry.org` or on Core's own names.
   - Mobile web stays fast, low-bandwidth, responsive, and resilient to spotty connections (server-backed draft recovery, idempotent retry safety, honest offline/interrupted-connection status).
2. **True offline field capabilities ship as a thin native mobile app (Expo / React Native) in Phase 39:**
   - When missionaries need durable offline contact/interaction logging, offline prayer/update drafting, queued reconnect replay, or restricted-country device safety (OS hardware keychain/Secure Enclave token storage, biometric app lock, rapid remote wipe, and immunity to iOS 7-day web storage eviction), Phase 39 delivers a thin native mobile wrapper over Core's existing APIs rather than weakening Ruling 1 on the web domain.
   - Finance mutations, approvals, publications, and restricted/care note caching remain permanently online-only across both web and native clients.

## Consequences

- Eliminates the Day-1 email vendor signup cliff for new ministries while keeping 100% white-labeled `ministry.org` sender identity and strict per-tenant reputation containment.
- Resolves the impossible contradiction between Ruling 1 Control #4 (service workers refused) and Phase 39's prior browser-PWA assumption.
- Managed email usage connects cleanly into Phase 45 SaaS metering/plans (`ADR-0245`).

## Amendments

- **2026-12-02:** The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) ended the shared website/admin address and kept service workers refused on both organization-owned names and Core's own names (control 4). The decision stands on that control and on the other reasons in Context: iOS Safari evicts browser storage, and a browser has no hardware keychain.

## Related Decisions

- [ADR-0029 — Tenant-owned Resend and composed delivery identities](./0029-tenant-owned-resend-and-composed-delivery-identities.md) (amended by Section 1 above)
- [ADR-0242 — Epistle-style Party-keyed Ministry Update partner access](./0242-epistle-style-party-keyed-ministry-update-access.md)
- [ADR-0245 — Unified Supporter Portal and Commercial Production Readiness Seams](./0245-unified-supporter-portal-and-production-saas-readiness-seams.md)
- [Adopt Tenant-Owned Domains](../../openspec/changes/adopt-tenant-owned-domains/design.md) (Ruling 1 Control #4)
