# ADR-0245: Unified Supporter Portal, Roadmap Decouplings, Starter Finance Role, and Commercial Production Readiness Seams (Phases 45–48)

**Status:** Accepted (2026-11-30 founder rulings). Records target product and architectural intent across `platform-surfaces`, Phase 12 starter roles, Phases 32/36/37/41, and new roadmap Phases 45–48; does not claim runtime implementation. Tracking issue: [AL-2914](https://github.com/Asymmetric-al/core/issues/2914).

## Context

The 2026-11-30 platform-wide congruence audit surfaced four cross-cutting product, roadmap, and commercial-readiness gaps that must be resolved cleanly before going to full production and onboarding paying ministries:

1. **Supporter / Trip Participant / Applicant surface fracture:** A single non-staff, non-appointed-missionary person (giving, praying, running a P2P trip fundraiser, attending an event/trip, or applying to mobilize) was split across `/donor-dashboard` (Phase 36), `/missionary` participant mode (Phase 41), and an unnamed surface (Phase 37), with no `participant` role boundary.
2. **Artificial roadmap dependency traps:** Phase 37 (even plain event/retreat registration) was blocked behind Phase 36 (P2P fundraising) while Phase 36 relied on Phase 37's shared `group` model; meanwhile native organization-wide email campaigns were trapped inside Phase 32 behind Phase 28 (Missionary Workspace), Phase 31 (Platform API), and Mailchimp Sync.
3. **Starter `Finance` role friction under `one_approver`:** The 2026-11-30 founder ruling set `one_approver` as the default for refunds and posted-gift corrections (direct execution for authorized approvers, request-review for non-approvers), yet Phase 12 seeded the starter `Finance` staff role as preparer-only — blocking solo finance staff in small ministries on Day 1.
4. **Six unowned B2B SaaS commercial & operational seams:** Because Asym charges `0%` on donations, SaaS subscriptions and usage metering are 100% of platform revenue, yet SaaS billing/non-payment dunning, tenant offboarding teardown/certified purge, per-tenant logical backup/restore + API/MCP/webhook rate-limiting/SSRF guards, self-serve signup/KYB/auto-domains, multi-currency missionary goals/expense FX, and UK Gift Aid / AU DGR / GDPR Art. 20 DSAR had no explicit roadmap ownership.

## Decision

### 1. Unified Supporter & Participant Portal (`apps/donor`)

- All non-staff, non-appointed-missionary experiences live inside **one unified Supporter Portal** (`apps/donor` — `/donor-dashboard` on Core's own donor name, amended 2026-12-02) branded with the tenant's unified Brand Version (`ADR-0243`).
- Navigation tabs render dynamically based on the person's actual context/relationships so ordinary donors see a clean, uncluttered experience:
  - **Giving & Receipts** (financial donors),
  - **Ministry Updates & Prayer** (financial donors and approved non-donor prayer partners under `ADR-0242`),
  - **My Campaigns** (P2P / trip fundraisers — Phase 36),
  - **My Trips & Events** (event registrants & trip participants — Phase 37),
  - **My Journey / Application** (mobilization applicants — Phase 41).
- Scoped `participant` / applicant authorization keeps private application, reference, and trip-readiness data isolated to the exact person and purpose. People graduate into **Missionary Workspace (`/missionary`)** only once actually appointed as a missionary. No 4th product app is introduced.

### 2. Clean Roadmap Decouplings (Phases 9, 32, 36, 37)

- **Shared `groups` belong in CRM (Phase 9):** Both Phase 36 (P2P fundraising teams) and Phase 37 (event/trip groups & rosters) consume CRM's shared group contract without circular dependency.
- **Plain event/retreat registration (Phase 37) decouples from P2P fundraising (Phase 36):** Phase 37's core registration, capacity, waitlist, rosters, and readiness workflows start cleanly on `5, 9, 13, 6, 29, 34`; Phase 37's optional trip-fundraising lane continues to reuse Phase 36 cleanly once Phase 36 is qualified — preserving the full product intent of both phases without artificial blocking.
- **Native organization email campaigns (Phase 32) decouple from Mailchimp Sync / Phase 31 / Phase 28:** Native org-wide email campaigns require only CRM + Phase 6/17 (`6, 3, 4, 9, 17`) so ministries can send organization newsletters immediately on Core's native email spine; external Mailchimp synchronization remains cleanly scoped on `28, 31` as an optional later connector.

### 3. Starter `Finance` Role Template Includes Prepare + Approve (Phase 12)

- Out of the box, the default starter **`Finance`** staff role template includes both preparation and approval capabilities for refunds and posted-gift corrections, aligning with the ratified `one_approver` default so a solo finance staff member in a small ministry works cleanly on Day 1.
- Larger organizations can enable `separation_of_duties` (or dollar-threshold two-person review) and split staff into separate preparer vs. approver roles in Mission Control at any time.

### 4. Commercial Production Readiness & Post-Launch Growth Phases (Phases 45–48)

Added directly to the canonical program roadmap (`docs/prds/sitestacker-parity/roadmap.md`, `phases.json`, `phase-map.md`):

- **Pre-Launch Gate (before onboarding paying external organizations):**
  - **Phase 45 — Commercial Billing, Tenant Lifecycle & Production Safety Foundation (`commercial-production-readiness`):**
    1. **SaaS Billing, Plans, Metering & Non-Payment Safety:** Subscription plans + usage metering (managed email, SMS), transparent grace/read-only dunning states that **never silently break active donor recurring gifts** or lock donors out of tax receipts.
    2. **Tenant Offboarding Teardown & Certified Purge:** Automated Vercel custom-domain fencing/detachment (closing dangling custom-domain takeover risk), revocation of Stripe/Resend/MCP/OAuth credentials, an explicit address for the closed-tenant export download (the `adopt-tenant-owned-domains` Rulings 4 & 8 assumption of a tenant home domain was superseded 2026-12-02), and certified final DB/Storage purge after retention windows.
    3. **Per-Tenant Logical Backup/Restore (DR) & API/MCP/Webhook Rate-Limiting / SSRF Protection:** Per-tenant logical export/point-in-time recovery strategy (since shared Postgres cluster PITR cannot roll back a single tenant), per-tenant/per-token API & MCP rate limits and connection-pool budgets protecting against noisy neighbors or runaway external agents, and strict outbound webhook SSRF defenses blocking private/loopback/link-local/metadata IP ranges.
- **Explicit Post-Launch Growth Phases (captured cleanly now without delaying initial launch):**
  - **Phase 46 — Self-Serve Tenant Signup, Charity KYB & Automated Domain Provisioning (`self-serve-onboarding-domains`):** Automates signup, charity KYB/vetting queue, and automated DNS/Vercel/managed-Resend provisioning once early operator-assisted pilot onboarding proves the flow.
  - **Phase 47 — Multi-Currency Missionary Goals & Local-Currency Field-Expense FX (`multicurrency-field-fx`):** Extends Phase 13/20/21 FX primitives to display multi-currency missionary support goals and capture local-currency field-expense receipts cleanly.
  - **Phase 48 — International Tax Packs (UK Gift Aid, Australia DGR) & GDPR Art. 20 Individual DSAR Export (`international-tax-dsar`):** Extends Phase 18/19 tax compliance beyond US/CA and delivers governed portable individual data export (GDPR Art. 20 DSAR, distinct from tenant-wide erasure/export in `ADR-0239`).

## Consequences

- Eliminates surface confusion for donors, prayer partners, trip participants, and mobilization applicants while keeping Missionary Workspace strictly for appointed missionaries.
- Unblocks plain event registration and native org email campaigns from unrelated dependencies while preserving every integration seam.
- Gives full production launch a clear, auditable Commercial Readiness gate (Phase 45) and prevents post-launch international, FX, and self-serve growth needs (Phases 46–48) from falling through the cracks.

## Amendments

### 2026-12-02: The Supporter Portal is served on Core's own names

The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) supersedes the `give.ministry.org` and single-domain home addresses this record gave the Supporter Portal, and the tenant-home-domain assumption for the closed-tenant export download. One unified, tenant-branded portal and everything else here is unchanged.

## Related Decisions

- [ADR-0210 — Code-authoritative capability foundation](./0210-code-authoritative-capability-foundation.md)
- [ADR-0239 — A tenant's erasure of a person stops at that tenant; closing an account is the person's own act](./0239-tenant-erasure-is-distinct-from-account-closure.md)
- [ADR-0240 — Agents as First-Class Users](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
- [ADR-0242 — Epistle-style Party-keyed Ministry Update partner access](./0242-epistle-style-party-keyed-ministry-update-access.md)
- [ADR-0243 — Declarative Web Studio and Unified Tenant Brand Theming](./0243-declarative-web-studio-and-unified-tenant-brand-theming.md)
- [ADR-0244 — Managed verified-domain email sending and native mobile field offline](./0244-managed-verified-domain-email-and-native-mobile-field-offline.md)
