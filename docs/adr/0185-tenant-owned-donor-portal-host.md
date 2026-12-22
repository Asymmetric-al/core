# ADR-0185: Tenant-owned Donor Portal host

**Status:** Accepted (founder rulings, Phase 24 D57-D58 — 2026-08-30; portal host clauses superseded 2026-12-02, see Amendments)

The Tenant-wide authenticated Donor Portal, its sign-in, callbacks and session cookies are served only on names Core controls, never on a Tenant-owned name (amended 2026-12-02, see Amendments). Every Site hands off to that same Tenant-wide account, but Site, host, and branding never establish identity or
authorization; protected access still intersects the exact current host
binding, validated session, same-Tenant donor relationship, application
authorization, and database isolation.

Tenant-facing portal, authentication, recovery, protected-action, and account
surfaces are Tenant-brand-native and expose no Asym co-branding; their address
is Core's own (amended 2026-12-02). Required legal, merchant, processor, payment,
security, accessibility, support, and privacy facts remain truthful. Losing a
Tenant-owned name affects that public website, not the donor account on Core's
name; its loss or replacement never rewrites donor, gift, document,
commitment, financial, or audit history.

The donor account on Core's own name presents exactly one current Tenant Donor Account Brand across
sign-in, claim, recovery, errors, navigation, account settings, and cross-Site
history. The Default Site, entry Site, locale, referrer, return destination,
last gift, and Site retirement never reskin that account surface. Verified
same-Tenant Site context may appear only as secondary attribution or a
validated return action. Brand publication is complete and prospective; it
does not rewrite historical artifacts or replace Site, Legal Entity, merchant,
issuer, support, or authorization truth.

Tenant customization remains bounded to governed assets and accessible
semantic presentation inside the shared code-owned product structure. No raw
HTML, CSS, JavaScript, arbitrary remote dependency, or layout/authentication
override is allowed. A missing decorative asset degrades to the trusted Tenant
text identity and safe neutral structure, never to Asym, another Tenant, the
Default Site, or an entry Site. D58 establishes this logical brand authority
without choosing a new table, a second theme system, or live inheritance from
Phase 17 email Brand Kits.

This decision amends only the global donor-visible origin clauses in
[ADR-0025 — producer-owned protected actions](./0025-producer-owned-protected-actions.md)/[ADR-0037 — exact-artifact access](./0037-scanner-safe-exact-artifact-access.md) and their Phase 17/D12 records; for a link that ends in a session, the 2026-12-02 amendment below governs. It preserves their scanner-
resistant transport, producer ownership, no-store behavior, authorization,
idempotency, and financial-truth invariants.

## Amendments

### 2026-11-24: The portal host is the organization's home domain (AL-2671; superseded 2026-12-02)

Under the owner's decision of 21 November 2026 that every organization's website
and dashboards use domains it owns, with paths for the dashboards, the one
Donor Portal host is the organization's designated verified home domain. It may
also serve a Site; the Donor Portal lives under its account path and the
dashboards under paths of the same domain. Everything else here stands: one
Tenant-wide account, Tenant-brand-native surfaces, no `asymmetric.al` fallback,
and a host that never establishes identity or authorization. OpenSpec change
`adopt-tenant-owned-domains` records the decision.

### 2026-12-02: Sign-in and the donor account stay on Core's own names

The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) (item 61 of [#2877](https://github.com/Asymmetric-al/core/issues/2877)) supersedes the preceding amendment and every clause of D57 that put the Donor Portal, sign-in, callbacks or session cookies on a Tenant-owned name. An organization's own name serves its public website and hands off to Core's name; a return link goes only to a public page on one of that organization's active names. The promise that a donor never sees an `asymmetric.al` address is replaced to that extent. One Tenant-wide account, one Tenant Donor Account Brand, no Asym co-branding on the pages, and a host that never establishes identity or authorization all stand.
