# Phase 10 — Sensitive-Data Classification & Restricted-Ministry Safety Foundation

> **Program:** SiteStacker Parity · **Phase:** 10 · **Status:** Groomed + founder-grilled (grill-with-docs, 2026-07-07; G1–G7 ratified) · **Base:** `develop`
> **Subtitle:** _The safety rails — classification, dual identity, the publication firewall, identity-access grants + break-glass — before custom fields and public pages can create unclassifiable data._
> **Roadmap:** [`roadmap.md`](./roadmap.md) slot 10 (Roadmap v3; unchanged numbering). **Gates:** Phase 11 (Custom Fields) and Phase 22 (Public Missionary Pages) must not build before this lands.
> **Hard prerequisites:** **Phase 3** (`field_policies` + the subtract-only projection resolver + export governance + audit spine — this phase _extends_ it) and **Phase 9** (the party graph + record shell classification attaches to). **Soft:** Phase 4 (identity/merge), Phase 5 (the public choke-point + cache invalidation the firewall/scrub reuse — a groomed Phase-5 deliverable that builds ahead of this phase), Phase 6 (the alert seam for break-glass).
> **Charter / roadmap / matrix:** `README.md`, `roadmap.md`, `phase-map.md`, `parity-matrix.md`. Decision log: scratchpad `phase10-safety-grill.md` (G1–G7 + AM1–AM18 + the adversarial pass).

> **Why this phase is different — read before scoping down.** A missions CRM is not a generic nonprofit CRM in one brutal way: **the database itself is a targeting list.** Roughly 60 countries are creative-access/restricted; a leaked real name, photo, or location for a worker there is a **physical-safety event** — surveillance, expulsion, imprisonment, or violence against the worker and local believers — not a privacy incident. And because this is a _missions_ CRM, essentially every person record reveals religious belief by mere presence (GDPR Art. 9 special-category data), with member care adding health/counseling/crisis data. Classification is **retrofit-impossible**: once notes, files, photos, and published pages accumulate unclassified, nobody hand-triages thousands of them, and the fresh-build/no-users window closes at first tenant onboarding. This phase builds the rails **before** any surface can render worker identity. "Ship now, harden later" is an unacceptable sequencing for any worker-rendering surface.

> **Founder grill (2026-07-07) — what this session changed.** A formal grill-with-docs pressure-tested the committed PRD and ratified G1–G7, then ran a four-lens adversarial pass (over-engineering / tech-debt / brittleness / safety-congruence). Net effect: a **leaner** phase (dropped a country-risk subscription engine, a trigger-word hook, and premature purge executors) that is simultaneously **safer** (data-layer alias enforcement, sole-entry firewall). Key rulings folded below: person-level `security_level` composes with Phase-3 field sensitivity through the **one** resolver (G1); a **minimal locked room** holds only publication-dangerous identity (G2); **country risk is tenant-sovereign** with an opt-in importable WWL seed and a person-always-wins override (G3); **"Security Clearance" is a capability admins toggle onto any role** (G4); **one `identity_access_grants` object** serves standing / requested / break-glass access (G5); reclassification triggers a **scrub of what we control + an honest-limitation notice** (G6).

> **Phase 18 generated-document amendment (2026-07-21).** Phase 10's
> strictest alias/withholding/publication policy applies before any generated
> document field, accessibility text, metadata, bookmark, filename, route,
> preview fixture, log, export, storage object, or role projection is produced.
> An already issued exact artifact is never silently rewritten. A current safety
> change may revoke future access or generation and require source-authorized
> correction/replacement through Phase 18 while retaining protected historical
> evidence under the applicable records contract.

---

## Problem Statement

The platform is about to grow surfaces that render and export people — custom fields (Phase 11), public missionary pages (Phase 22), newsletters (Phase 28/32), search (Phase 40), and broader exports — but it has **no way to say which people, fields, notes, or files are sensitive, and no structural guarantee that a sensitive worker's real identity cannot reach a public surface.** Concretely:

1. **There is no person-level sensitivity.** Phase 3 classifies _fields_ (`sensitivity_category`), but nothing says "this **worker** is in a restricted country — never publish their real name, photo, or location anywhere." Publication is a per-record, cross-field property that field policy cannot express.
2. **There is no dual identity.** A worker has one name today. There is no separation between a **legal name** (internal, classified) and a public **display name / alias** — the thing every creative-access agency uses. Without it, any public rendering leaks the real name.
3. **There is no publication firewall.** Even with a "don't show this" flag, a real name/photo/country can leak through secondary vectors nobody guards individually: fund names, campaign slugs, Stripe statement descriptors, receipt PDFs, OG images, sitemaps, URL slugs, search indexes, CSV exports, webhook payloads, **Support Hub replies**, future **AI/search summaries**, photo EXIF/geodata. SiteStacker's answer is a per-page "Authenticate" checkbox — which makes safety depend on an admin configuring every page correctly. That is the anti-pattern.
4. **There is no read-audit, identity-access model, or break-glass for the most sensitive data.** Phase 3 audits `care`/`security` field reads and _deferred_ break-glass to a later phase. For restricted-worker and crisis data, "who viewed this, when, from where, why," a governed way to grant one staffer access to one worker, and a controlled emergency-access path are safety requirements, not nice-to-haves.
5. **The platform's own pipes leak.** Observability (Sentry, logs), support tooling, and demo seeding can expose restricted fields to Asym staff or third-party processors — undermining the Art. 9(2)(d) "no disclosure outside the body" posture the whole legal footing rests on.

Build custom fields, public pages, or search on top of this and the leak is baked in — and in this domain a leak is a physical-safety event.

## Solution

An **Asym-owned sensitive-data safety foundation** that **extends** the Phase 3 classification/projection floor with the rails a missions CRM needs, landed **before** any worker-rendering surface. It is deliberately the **foundation**, not the member-care product (that is Phase 38). Its shape:

1. **A person-level security classification** (`security_level`, a small fixed enum) on the party — orthogonal to Phase 3's field `sensitivity_category` — defaulted from a **tenant-sovereign, versioned country-risk table** (with an opt-in importable persecution-index seed), and driving publication. Field need-to-know and person publication **compose: strictest-applicable wins** through the one resolver.
2. **Dual identity on the party**: a **legal name** (security-classified, in a separate table) vs a public **display name / alias**, with photo, biography, generalized region, and real country as classified attributes. Public surfaces read **only** the sanitized public projection. A worker at `restricted`/`high_risk` **must** have an alias — enforced at the data layer.
3. **The publication firewall as a sole-entry architectural invariant** — every public/external egress passes through the **one** public-projection function (extending the Phase-5 sole-entry choke-point), so a restricted worker's real name/photo/country is **structurally unreachable**, with each secondary-leak vector enumerated and enforced at that one door.
4. **Restricted-tier data in a separate table with its own RLS** (not masked columns), and **ABAC predicates** (security-level ceiling, team/assignment relationship, identity-access grant) folded into the **one** Phase-3 subtract-only resolver — one policy vocabulary, not two.
5. **Append-only sensitive-read audit** (extended from Phase 3's `care`/`security` field reads to the restricted tier) plus **one identity-access-grant object** serving three tempos — standing (a role capability), requested (any staff → clearance-holder approves), and **break-glass** (emergency, loud, reviewed).
6. **Consent & publishing preferences** per person (explicit consent to publish name/photo/story; hard do-not-publish flags), wired into the **in-flight** consent gate, plus **telemetry redaction** of the locked-room fields so the platform's own pipes do not become the leak.

Everything **reuses and extends** what already exists or is groomed ahead of it (Phase 3's `field_policies` + resolver + export governance + audit; the Phase-5 public projection + cache invalidation; the shipped member-care tables — `member_care_private_notes` et al.; the **in-flight** consent gate, PR #502) — it forks nothing. Steady state: a restricted worker is a first-class record staff can operate on, whose real identity is **incapable by construction** of reaching a public surface.

---

## User Stories

### Security-cleared staff — classification & identity

1. As a **security-cleared staff member**, I want to set a worker's security level (Standard → High-risk), so that every surface treats their data at the right sensitivity without me configuring each page.
2. As a **security-cleared staff member**, I want a worker's security level to _default_ from our tenant's own country-risk settings, so that a new restricted-country worker is protected the moment they are created — while our organization stays in full control of that policy.
3. As a **security-cleared staff member**, I want to maintain a worker's **legal name** separately from their **public alias**, with photo/biography/region/country classified, so that the public sees only what is safe to show.
4. As an **admin**, I want to grant "Security Clearance" to any role we choose (member care, mobilization, regional leads), so that the right people — however many we decide — can see protected identities, and I can see at a glance how many people hold it.
5. As an **admin**, I want the classification vocabulary to be small and fixed (with configurable country mappings), so that our policies stay testable and staff are not overwhelmed.

### The platform — the publication firewall

6. As the **platform**, I want a restricted worker's real name, photo, and country to be **structurally unreachable** from public-site queries, CMS content, donor-portal APIs, OG images, sitemaps, URL slugs, and receipt/email templates, because every public egress passes through one firewalled projection.
7. As the **platform**, I want every secondary-leak vector — fund names, campaign slugs, Stripe descriptors, receipt PDFs, search indexes, CSV exports, webhook payloads, Support Hub replies, future AI summaries, photo EXIF/geodata — to enforce the firewall at that single door, so that the leak cannot escape through a side channel.
8. As the **platform**, I want field need-to-know (Phase 3) and person publication (this phase) to compose with **strictest-wins**, so that a public field on a restricted worker is still withheld.

### Staff operator — need-to-know & access

9. As a **staff operator**, I want to see and work with a restricted worker's operational data I am entitled to, so that mobilization and finance are not blocked — while data above my clearance is simply absent.
10. As a **staff operator without clearance**, I want to **request** access to one specific worker's protected identity, for a fixed period or indefinitely, so that a legitimate one-off need doesn't force me into a broad role or an emergency door.
11. As a **crisis responder**, I want a **break-glass** path — emergency access with a mandatory reason that fires a real-time alert and lands in a review queue — so that when the cleared people are unreachable I can still act, and the access is reviewed afterward.

### Auditor / compliance — audit, consent

12. As an **auditor**, I want every read/export/print of a restricted-tier record logged (who, when, from where, why), and every access grant listed with its age and reason, so that access to the most sensitive data is provable.
13. As a **compliance owner**, I want per-person publishing consent and hard do-not-publish flags honored everywhere, so that we never disclose a person's identity outside the organization without consent (GDPR Art. 9(2)(d)).
14. As a **compliance owner**, I want the locked-room fields redacted from platform telemetry (error tracking, logs, support tooling, demo seeds), so that our own pipes do not become the leak and third-party processors never receive restricted data.

### Missionary / worker — self-protection

15. As a **restricted-country worker**, I want to control whether my name, photo, and story are ever published, so that my safety and my local community's safety are not decided for me.
16. As a **worker**, I want photos I or my org upload to have location metadata scrubbed before they can be published, so that an image cannot betray my location.

### Founder / organization

17. As a **founder**, I want the safety rails in place before custom fields, public pages, newsletters, or search ship, so that we never have to retroactively triage unclassified sensitive data.
18. As the **organization**, I want our existing CCI-style security policy (security levels, publication rules, need-to-know) to be **enforced by the product**, not merely stored — and to own that policy ourselves.

---

## Implementation Decisions

### A. Architecture rulings

- **A1 — Extend Phase 3; one classification vocabulary, two orthogonal axes.** _(G1.)_ Phase 10 does **not** fork a parallel classification model. Field need-to-know stays Phase 3's `field_policies.sensitivity_category` (the fixed six: `public, contact, internal, financial, care, security` — `security` is the restricted-data field hook, `care` the member-care hook). Phase 10 adds one **orthogonal** axis — a person-level **`security_level`** governing **publication** — and wires it through the **same** subtract-only resolver. Both compose: **strictest-applicable wins.** **Debt guardrails:** each check stays a small, separately-tested pure function and the resolver only _composes_ (no god-function); the `security_level` **ordering has one source of truth** (a rank used by the strictest-wins comparison), not scattered app code; strictest-wins is a lattice meet, so future axes add terms to a `min()` without coupling. _(ADR 1.)_
- **A2 — `security_level` is a small fixed enum, defaulted from tenant-sovereign country risk.** _(G2/G3.)_ `security_level ∈ {standard, sensitive, restricted, high_risk}` (TEXT+CHECK, **fixed** — tenants configure country→level _mappings_ and defaults, never invent tiers, so RLS/egress/compliance stay testable; TEXT+CHECK keeps a future 5th level a cheap `CHECK` migration). It defaults from a **tenant-owned, versioned `country_risk` table**; the platform ships an **opt-in importable seed** derived from an external persecution index (e.g. Open Doors World Watch List tiers) that a tenant can one-click load — **not** a subscription/sync engine (annual refresh = the platform republishes the seed, the tenant re-imports, the ratchet applies). **Ratchet rule:** an import may _raise_ suggested defaults but **never auto-lowers** any existing worker's level — a lowered country tier produces a review item. **Per-person always overrides** the country default: an openly-listed worker in a closed country is first-class (recorded reason). A **`security_level_source` marker** (`manual | country_default`) distinguishes "someone decided" from "nobody looked," powering the **"workers with an unreviewed security level"** data-health signal (Phase 8 catalog) that keeps the small-tenant gap _visible, never silent_. `standard` is the default for the vast majority of records. _(ADR 2.)_
- **A3 — Dual identity on the party; alias enforced at the data layer.** _(G2.)_ The person party carries a public **display name / alias**; **legal name + real country + precise location + real photo** move to a **separate restricted table** (§D). A party at `security_level ∈ {restricted, high_risk}` **must** have a `display_name` distinct from the legal name — enforced by a **constraint/trigger at the data layer**, and an API/import that sets a restricted level without an alias is **rejected** (fail-closed). The firewall **never** falls back to the legal name. Reclassification to a restricted level requires the alias first. _(ADR 3.)_
- **A4 — The publication firewall is a sole-entry architectural invariant.** _(G-firewall + ADV-B2.)_ Enforcement is **sole-entry**, mirroring Phase 5: every public/external egress goes through the **one** public-projection function (`toPublicProjection(party)`), which returns only public-tier fields for the party's `security_level` and structurally omits restricted attributes. A **CI lint guards the sole entry** (no public/external egress may bypass it) — _not_ a per-file "did you import the predicate" check a new route could evade. **Every secondary-leak vector routes through that one door:** fund/campaign names and slugs (never derived from a restricted worker's real name — enforced at fund creation, Phase 13), Stripe descriptors and receipt PDFs (alias/fund-code — exact string decided **with Phase 13/18**), search indexing (restricted tier excluded), CSV/export (Phase-3 export governance extended), webhook/API payloads (Phase-31 projection), **Support Hub replies**, **future AI/search summaries**, and **photo EXIF/geodata scrubbed on upload** for worker-linked media. SiteStacker's page-level "Authenticate" checkbox is the rejected anti-pattern. _(ADR 4.)_
- **A5 — Restricted-tier data in a separate table with its own RLS; never masked columns.** _(G2.)_ The restricted identity attributes live in **`party_restricted`** (separate table, own RLS, non-exposed schema / Data-API-revoked) — not masked columns on shared tables (view `security_invoker` and column-grant footguns make masking fragile in exactly the highest-stakes data). **Standing rule:** a new restricted table is added **only when publication of that data endangers a person**; everything else is field policy. `member_care_private_notes` keeps its own room (classified `care`); Phase 29 restricted files reuse the _pattern_, not this table. _(ADR 5.)_
- **A6 — RBAC + ABAC through the one resolver.** _(G1/G4.)_ Coarse roles gate surface/module access; **attribute predicates** — `security_level` ceiling, team/assignment relationship, an active identity-access grant — are added to the **Phase-3 subtract-only resolver** as a composing `security_scope` predicate (`effective = field_policies ∩ row_scope ∩ record_flags ∩ record_state ∩ security_scope`). One policy vocabulary; the resolver still only ever _subtracts_. **Cross-ref:** Phase-3's resolver (#493) must be built **predicate-extensible** so `security_scope` is additive, not a fork. _(NIST SP 800-162 ABAC.)_ _(ADR 6.)_ _(amended 2026-11-17; see the dated CRM, CMS and database foundation amendment): the resolver extended is the projection resolver in `packages/api/src/projection`, which WP4 of the plan wires into the donor-portal, missionary-workspace and governed-export responses; no handler calls it today._
- **A7 — "Security Clearance" is a capability; access is one grant object across three tempos.** _(G4/G5.)_ **Security Clearance** is a capability (`security_clearance`) admins **toggle onto any role** (member care, mobilization, regional leads); the admin role ships with it **on but removable**; it is **separate** from care-data access (a role may hold both, but granting one never grants the other; **Phase 10 defines and ships only the `security_clearance` capability** — the care-data-access capability itself is owned by member care / Phase 38; Phase 10 only guarantees the two stay separate flags); every flip is audited and a **breadth stat** ("N people hold Security Clearance") is always visible. _(2026-11-30 founder ruling alignment with Phase 38: `care.access` stays OFF by default for `tenant_admin`; small-org admins who serve in Member Care explicitly assign themselves `staff:member_care` through a clear, audited permissions UI displaying a matching live breadth stat — "N people have Member Care access" — while sealed care-case notes remain readable only by named case participants, with crisis break-glass as the sole emergency override, and general CRM profiles show zero "active care case" badge or existence hint.)_ Access to the locked room comes through **one `identity_access_grants` object** in three tempos: **(1) standing** = the role capability; **(2) requested** = any staff member requests access to one worker → any clearance-holder approves/denies → **fixed period or indefinite**; **(3) break-glass** = instant emergency access, mandatory free-text reason, 24h self-expiry, loud alert (Sentry + the Phase-6 seam), mandatory post-review. A grant's power is **checked live at read** (a JOIN over active tenant membership + active grant), so a departed staffer's grant is inert immediately (belt-and-suspenders revoke-on-departure). Grants are the **identity room only** (never care notes). Phase 12 owns the full grant-management product (bulk/regional grants, policies, delegation, audit reports) — the grant table's subject/scope are **named so Phase 12 extends them additively**. _(ADR 7.)_
- **A8 — Consent, publishing preferences, and telemetry redaction.** _(G6-consent.)_ Per-person **consent & publishing preferences** (explicit consent to publish name/photo/story — Art. 9 explicit-consent quality; **hard do-not-publish** flags) wired into the **in-flight** consent gate (`packages/api/src/email/consent.ts` — PR #502, **not yet merged**; extend when it lands, never fork). The **Art. 9(2)(d)** "no disclosure outside the body without consent" invariant is product behavior; the platform's **own pipes count as "outside the body"** — the **locked-room fields** (a fixed allow-list: legal name, real country, precise location, real-photo refs) are **redacted from telemetry** (Sentry, logs, support tooling, demo seeds). This is a fixed allow-list at those boundaries, **not** a general PII-scrubbing engine. **Phase 22 D26 later qualifies only its ordinary Page and Ministry Update candidate input: absent granular rows do not create another editorial checklist, while every known direct objection, hard `do_not_publish`, restricted-person rule, and stricter safety result still wins.** _(ADR 8.)_
- **A9 — Phase 10 builds the rails; Phase 38 builds the care product.** _(G-boundary.)_ In scope: the classification axes, `security_level` + tenant country-risk, dual identity + the sole-entry firewall, consent/publishing prefs, egress enforcement, read-audit + the identity-access/break-glass model, the separate-restricted-table pattern, telemetry redaction, the Settings→Security surface. **Reserved to Phase 38:** the member-care case product (sealed care-note UI, provider-type + limits-of-confidentiality, duty-to-warn, crisis-ops UI + emergency-contact trees, **the exposure report**, DSAR/erasure tooling, compliance-evidence surfaces). The member-care tables (`member_care_private_notes` + `member_care_activities`/`goals`/`requirements`) already ship — Phase 10 **classifies** them; Phase 38 builds the care product on them. _(ADR 9.)_
- **A10 — Reclassification triggers a scrub of what we control + an honest-limitation notice.** _(G6.)_ Raising a worker's `security_level` fires a **retro-scrub trigger** that **reuses Phase-5's cache invalidation** for that party's public surfaces (the firewall is the forward backstop, so the next render is alias-clean regardless) and emits a **"purge-required" event**; the per-surface purge _executors_ (public pages, search index, sitemap) are built by the phases that own those surfaces (22/40) — Phase 10 does **not** build purge for surfaces that do not exist yet. The scrub completion carries a static **honest-limitation notice**: _"Forward exposure removed. Previously sent emails, issued receipts, and past exports are **not** retracted by this action."_ The queryable **exposure report** is **Phase 38** (its sources — communication events, receipt facts, export audit — are append-only, so zero rework to defer). Issued **receipts are immutable** (never rewritten; future renders use the alias/fund-code). **Downgrades (restricted → open) are human-only** — explicit consent + a clearance-holder action — and cancel any pending grants for that worker. _(ADR 10.)_ _(amended 2026-11-17; see the dated CRM, CMS and database foundation amendment): the retro-scrub needs no cache invalidation. Nothing public is served without a current admission read, and the restrict command withdraws every live release about the worker and marks the approved profile revision withdrawn in the same transaction, so the change reaches the public site at the next request._

### B. Deep modules

- **`classification`** — the `security_level` enum + its **single ordering/rank**; the tenant `country_risk` table + the opt-in importable seed + the ratchet; `resolveSecurityLevel(party)` (person-manual > tenant country-override > imported default, in one ordered function) and `effectiveSensitivity(field, party)` (strictest-wins composition of Phase-3 `sensitivity_category` and `security_level`). Pure, data-first.
- **`identity/dual` (extend the party service)** — alias vs legal-name accessors; the clearance/grant-gated legal-name read; the classified-attribute readers; the **data-layer alias-required enforcement** (A3).
- **`publicationFirewall`** — `toPublicProjection(party)` (the sole public door) + the enumerated egress guards, each calling it; the **sole-entry CI lint**; the media EXIF scrub. Extends `cms/public` + `public-giving/projection.ts`.
- **`resolver` (extend Phase 3)** — add the `security_scope` predicate (level ceiling + team/assignment + active grant) to the subtract-only resolver. No new resolver; one chokepoint.
- **`sensitiveAudit` (extend Phase 3 audit)** — the append-only restricted-read log + the audit-of-audit classification; `recordSensitiveRead(actor, record, action, reason?)`.
- **`identityAccess`** — the one `identity_access_grants` object: `requestAccess(actor, worker, duration?)`, `decideRequest(grantId, approver, allow)`, `requestBreakGlass(actor, worker, justification)` (instant, time-boxed, alerts + review item); `reviewGrant(grantId, reviewer)` (closes a break-glass review — writes `reviewed_at`/`reviewed_by`); the **checked-at-read** effectiveness join; expiry that transitions `state`→`expired` at `expires_at` (24h for break-glass); membership-bound revoke; the **`security_clearance` role-capability toggle** (audited on every flip) + the **breadth-stat** count (standing access = holding the capability).
- **`consent/publishing` (extend the consent gate)** — publishing-consent + do-not-publish flags consumed by the firewall and the send seam.
- **`telemetryRedaction`** — the fixed locked-room-field redactor applied at the Sentry/log/support/demo-seed boundaries.

### C. Predecessor plug-ins (extend, never fork)

- **Phase 3 (hard).** `field_policies` + the subtract-only resolver + export governance + the audit spine are **extended**: `security` is the restricted field hook; the resolver gains the `security_scope` predicate (**resolver #493 built predicate-extensible**); **export governance gains the firewall predicate and covers `party_restricted` — clearance-gated + sensitive-export audit** (a bulk legal-identity export is audited); the audit gains the restricted tier. Phase 3 **explicitly reserved** break-glass and blanket read-auditing for this phase.
- **Phase 9 (hard).** Classification + dual-identity columns attach to the party graph + record shell; the record header's privacy indicator (Phase 9 D4) lights up with the real `security_level`; the member-care exclusion rule is subsumed by this classification. `display_name` is **reused** from Phase 9 (not added); Phase 10 requires the Phase-9 subtype write-through to write the **alias** (never the legal name) into `display_name` for restricted-tier workers. **The Phase-9 "no new inline contact columns on `parties`" migration lint is extended (AM7):** any new party column requires a classification ruling in the migration manifest — `security_level` and `display_name` are the allowed classified additions here.
- **Phase 5 (extend).** The public-projection choke-point + defense-in-depth isolation are the firewall's foundation; Phase-5's **cache invalidation** deliverable is reused by the retro-scrub.
- **Phase 4 (soft).** Merge must never widen exposure: a merge takes the **strictest** `security_level` of the pair; the winner keeps the surviving `party_restricted` row; the **loser's identity-access grants are revoked** (access re-granted against the survivor); dedupe/merge of restricted-tier parties is **clearance-gated** (name-matching needs the legal name). `party_restricted` joins the Phase-4 A9 re-point list.
- **Phase 6 (soft).** The `sendEmail` seam is the break-glass alert channel and the do-not-publish enforcement point for outbound. Pre-Phase-6, break-glass alerts via Sentry + the in-app review queue (which is the durable capture) — acceptable for the foundation.
- **Phase 2 (inherited).** Tenant-scope only. **Phase 0 (inherited).** Built/Live/Confirmed evidence.
- **Forward requirements this phase seeds:** Phase 22 publishing must consume the firewall **and** add a publish-time **"unreviewed security level"** gate (belt-and-suspenders for G3-B's residual small-tenant risk; publishing is already explicit + consented = fail-safe). Phase 7 receipt **facts** must embed no worker identity (verified at amendment time); the fund-name rule lands at Phase 13. Phase 40 inherits the restricted-tier search/AI exclusion.

### D. Data model (tenant-owned relations use composite `(tenant_id, id)` keys and FORCE RLS)

Every tenant-owned relation below has non-null tenant identity, composite keys,
and FORCE RLS. An explicitly named platform-reference relation is the only
non-tenant exception; it is private, read-only, and unavailable through the
tenant Data API.

**Net-new / extended:**

- **`parties` / person subtype — extend:** `security_level` (TEXT+CHECK `standard|sensitive|restricted|high_risk`, `NOT NULL DEFAULT 'standard'`), `security_level_source` (TEXT+CHECK `manual|country_default`), `display_name` (the public alias — **reused** from Phase 9's write-through `display_name`, not a new column), a `security_country` reference used for the default. **CHECK/trigger:** `security_level ∈ {restricted, high_risk}` ⇒ `display_name` present and distinct from the legal name (A3). Legal name + real country + precise location move to `party_restricted`.
- **`party_restricted` (separate table, own RLS, non-exposed schema)** — `tenant_id`, `id`, `party_id`, `legal_name`, `real_country`, `precise_location`, `real_photo_ref` (points into a **non-public storage bucket**, signed URLs only), publication notes; unique `(tenant_id, party_id)` plus composite foreign key `(tenant_id, party_id) → parties(tenant_id, id)`. RLS: only the `security_clearance` capability / an active grant + the resolver's `security_scope`. _(amended 2026-11-17; see the dated CRM, CMS and database foundation amendment): `party_restricted` sits in the existing `private` schema, which the Data API does not expose, with row security forced and a guard policy, and is read only through one definer function, which checks clearance or a live access grant and writes the read-audit row in the same call. The real photo is served by Core's media route on its signed-in path to a caller that function admits, never by a signed URL._
- **`platform_country_risk_seed` (platform reference; not tenant-scoped)** — immutable `seed_version`, `country_code`, `default_security_level`, `source_ref`, and `effective_at`; primary key `(seed_version, country_code)`. It is not exposed through the tenant Data API and is readable only by the private import command.
- **`country_risk` (tenant-owned, FORCE RLS)** — non-null `tenant_id`, `id`, `country_code`, `default_security_level`, `source_ref` (free-form — e.g. "WWL 2026 tier N"; **source-agnostic** for future indices), `version`, `effective_at`, and optional `imported_seed_version`; primary key `(tenant_id, id)` and unique `(tenant_id, country_code, version)`. The server derives the tenant, selects seed rows only by `(seed_version, country_code)`, and copies them into tenant-owned rows. Tenant resolution never depends on caller-supplied tenant identity, and tenant reads never join through another tenant's rows.
- **`party_publishing_consent`** — per-person: `tenant_id`, `id`, `party_id`, `publish_name`/`publish_photo`/`publish_story` (bool + consent evidence), `do_not_publish` (hard flag), consent timestamps; _(amended 2026-11-17; see the dated CRM, CMS and database foundation amendment): the hard do-not-publish flag is kept on the Party, beside the security level and the public alias, and changes only through the set-worker-identity, restrict and lift commands; the granular publish preferences stay here._ unique `(tenant_id, party_id)` plus composite foreign key `(tenant_id, party_id) → parties(tenant_id, id)`. It has its own forced RLS and never relies on a caller-supplied `party_id` without same-tenant proof. Consumed by the firewall + the send seam. Under Phase 22 D26, absence of the three granular affirmative records alone does not create a Page/Update checklist or deny its whole-candidate path; any recorded objection, hard flag, restriction, or stricter current safety result remains subtractive and non-overridable.
- **`sensitive_read_audit`** (extend Phase 3 audit posture) — append-only: `tenant_id`, `id`, `actor_profile_id`, `record_ref`, `action` (`view|export|print`), `reason`, `origin`, `at`. Itself classified (its own RLS tier).
- **`identity_access_grants`** — the one grant object (replaces the earlier `break_glass_grants`): `tenant_id`, `id`, `actor_profile_id`, **`subject_type`** (`party` now; named so Phase 12 adds `role`/`region` additively), **`scope_ref`** (the worker), `grant_type` (`requested|break_glass`), `reason`, `granted_by_profile_id` (approver, or self for break-glass), `granted_at`, `expires_at` (**NULL = indefinite**), `reviewed_at`, `reviewed_by`, `state` (`requested|granted|denied|expired|revoked`). Effectiveness is a **read-time JOIN** with active membership; state transitions are **concurrency-guarded** (decide only when `state='requested'`).
- **`field_policies` census rows** — the new restricted-tier fields + the new tables' fields registered with `sensitivity_category='security'` (or `care`) so the resolver, export governance, and telemetry redaction cover them by construction.

**Reuse:** the Phase-3 `field_policies` + resolver + export governance + audit; the shipped member-care tables (`member_care_private_notes` et al.; classified, not rebuilt); the Phase-5 public projection + cache invalidation; the in-flight consent gate. **Supabase RLS rules** (from Phase 3/8): `(select …)` initPlan wrap, `TO authenticated`, one policy per op with `WITH CHECK`, index non-leading policy cols, `security definer set search_path=''` authz in a private schema, named CHECKs, `NOT VALID`→`VALIDATE`, run the security advisors; **`party_restricted` in a non-exposed schema and/or Data-API-revoked.**

### E. Contracts / wiring

- **Mission Control → Settings → Security** (the phase's admin surface; **scoped to clearance + country-risk + grants** — general role-capability config stays Phase 12, which later absorbs/deepens this page): role **Security Clearance** toggles with member counts + a confirm dialog ("People with this role will be able to view protected identities of restricted workers. This action is recorded."); the **breadth stat**; the tenant `country_risk` table + the **one-click "enable World Watch List-derived defaults"** import; the **request queue** + the **standing-grants list** (each grant's age + reason, one-click revoke by any clearance-holder); links to the read-audit and break-glass review queues.
- **The firewall predicate is one function** called at the single public/external egress door; the **sole-entry CI lint** asserts nothing bypasses it (mirrors the Phase-5 sole-entry and Phase-6 sole-seam lints).
- **Break-glass** fires through the Phase-6 seam (`crm_alert`-style, `staff_only`, no person link in the alert body) + Sentry; the grant is time-boxed, checked-at-read, and lands in the review queue.
- **Reclassification** fires the Phase-5 cache invalidation + a "purge-required" event via the shipped Inngest runtime; per-surface purge executors are the owning phases' (22/40). _(amended 2026-11-17; see the dated CRM, CMS and database foundation amendment): no cache invalidation is fired; reclassification withdraws by command and admission refuses on the next request._

### F. Architecture Decision Records

1. Extend Phase 3; two orthogonal axes (field sensitivity + person `security_level`), strictest-wins as a lattice meet, one resolver, one ordering source of truth.
2. `security_level` fixed enum defaulted from a **tenant-sovereign** versioned country-risk table + an opt-in importable seed (not a subscription engine); the ratchet; person-always-wins; the `security_level_source` marker + unreviewed-worker signal.
3. Dual identity (legal name in a separate table vs public alias); **alias enforced at the data layer** for restricted tiers; classified attributes.
4. The publication firewall as a **sole-entry** architectural invariant + the enumerated egress guards + the sole-entry lint.
5. Restricted data in a separate table with its own RLS; never masked columns; the "only when publication endangers" standing rule.
6. RBAC + ABAC through the single subtract-only resolver (`security_scope`); Phase-3 resolver built predicate-extensible.
7. **Security Clearance** as a role-toggled capability; **one `identity_access_grants` object** across standing/requested/break-glass; checked-at-read + membership-bound; Phase-12-extensible subject/scope.
8. Consent/publishing preferences + Art. 9(2)(d) as product behavior + telemetry redaction (a fixed locked-room allow-list; the platform's own pipes are "outside the body").
9. Phase 10 rails vs Phase 38 care product (incl. the exposure report) — the boundary.
10. Reclassification triggers a scrub of controlled surfaces (reusing Phase-5 invalidation) + an honest-limitation notice; per-surface purge deferred; a **downgrade (restricted→open) requires explicit consent + a clearance-holder action** — never silent or automatic (raising protection is the safe, ratchet-driven direction).

---

## Testing Decisions

A failure fails the build — leaks here are physical-safety events, and RLS/firewall refusals are silent by design (assert with `is_empty()`-style + refusal expectations).

- **Publication firewall (the headline negative tier):** for a `restricted`/`high_risk` worker, the real name/photo/country is **absent** from every public/external egress — the public reader, CMS serializer, giving projection, receipt render, OG image, sitemap, search index, CSV export, webhook payload, and Support-Hub reply each get only the public projection; a fixture that adds a restricted field to any egress **fails**; a **new egress route that bypasses the sole-entry door fails the CI lint**. A slug/fund/descriptor derived from a real name for a restricted worker is rejected.
- **Data-layer alias enforcement:** setting `security_level` to `restricted`/`high_risk` without a distinct `display_name` — via service **or import** — is rejected (fail-closed); the firewall never falls back to the legal name.
- **Strictest-wins composition:** a `public` field on a `restricted` worker is still withheld from public surfaces; the ordering rank has one source of truth.
- **Restricted-table isolation:** `party_restricted` rows are invisible without `security_scope`; a service-role path with tenant-A context cannot read tenant-B restricted rows; cross-tenant + clearance isolation extends the Phase-4 tier.
- **Identity access + break-glass:** a request → approve grants time-boxed (or indefinite) access; a **departed staffer's grant is inert at read**; break-glass grants instant access, fires the alert, and enqueues a review item; concurrent decisions are state-guarded; the audit table is itself access-restricted; export of `party_restricted` is clearance-gated + audited.
- **Ratchet:** re-importing a `country_risk` seed that lowers a country tier does not auto-lower any existing worker's `security_level` — it emits a review item; an import that raises a suggested default is applied, and the person-level setting always overrides the country default.
- **Consent + telemetry:** a `do_not_publish` person is never published on any surface; a locked-room field never appears in a captured Sentry event/log/support payload/demo seed (a fixture that leaks one fails).
- **Reclassification:** raising to `restricted` fires the Phase-5 invalidation + purge-required event; the firewall re-evaluates; the honest-limitation notice is present; a restricted worker **cannot be silently downgraded** (restricted→open requires explicit consent + a clearance-holder action); downgrade cancels pending grants.
- **Structural:** the sole-entry CI lint; the extended party-column migration lint; the Supabase security advisors; a `security_level` CHECK negative test.

---

## Out of Scope (reserved seams — documented, not built)

- **The member-care case product** — sealed care-note UI, provider-type + limits-of-confidentiality, duty-to-warn/mandatory-report workflows, crisis-ops UI + emergency-contact trees, **the queryable exposure report**, DSAR/erasure tooling, compliance-evidence surfaces → **Phase 38** (builds on this foundation + the shipped member-care tables; the exposure report's sources are append-only, so zero rework to defer).
- **The full grant-management / permission-configuration product** — bulk/regional grants, grant policies, delegation, audit reports, the general role-capability grid → **Phase 12**; Phase 10 ships the `security_clearance` capability toggle + the simple per-worker request/approve/break-glass flow on a Phase-12-extensible grant table.
- **The public missionary page rendering** — **Phase 22** consumes the firewall + public projection + adds the publish-time unreviewed-level gate; it does not build them.
- **Custom-field classification UI** — **Phase 11** must obey this model from field creation; Phase 10 provides the classification the custom-field catalog inherits.
- **Per-surface purge executors** (public pages, search index, sitemap) — built by **Phases 22/40** consuming Phase 10's purge-required trigger; Phase 10 reuses only Phase-5 cache invalidation.
- **The exact restricted-worker descriptor/receipt string** — decided **with Phase 13/18** (alias vs fund-code); Phase 10 reserves the seam + enforces "not the real name," with the fund-name rule at Phase 13.
- **Trigger-word content detection / AI moderation** — no phase owns it; **not even a reserved hook** (dropped as speculative). The review-verdict contract (`allowed|needs_review|blocked`) is kept for Phases 22/28.
- **AI/search over restricted data** — restricted tier is **excluded** from indexing and any future AI context (**Phase 40** inherits the rule); Phase 10 does not build search or AI.
- **A general PII-scrubbing engine** — telemetry redaction is a fixed locked-room-field allow-list, not a platform-wide PII scanner.

---

## Further Notes

### Dependency Ledger

- **Hard:** **Phase 3** (#489 — the classification/resolver/export/audit floor this phase extends; its resolver #493 built predicate-extensible; it explicitly reserved break-glass + blanket read-audit for here) and **Phase 9** (#604 — the party graph + record shell classification attaches to; its column lint extended).
- **Soft:** **Phase 4** (merge must not widen exposure; loser grants revoked; restricted dedupe clearance-gated), **Phase 5** (the public choke-point the firewall extends + the cache invalidation the scrub reuses — a groomed Phase-5 deliverable that builds ahead of this phase), **Phase 6** (the break-glass alert seam + do-not-publish outbound; pre-Phase-6 the in-app review queue is the durable capture).
- **Gates (must not build before Phase 10):** **Phase 11** (custom fields would otherwise mint unclassifiable leak paths), **Phase 22** (public pages would render identity with no firewall). Phase 28/32 (newsletters), Phase 40 (search/AI), and broader exports also inherit the firewall.
- **Graph:** `3 → 9 → 10`; Phase 10 gates 11/22. No cycle.

### Best-practice grounding (verified this grill + adversarial pass)

Creative-access/missions-security practice (pseudonyms, no public photos/location, generalized geography, assume-intercepted comms — CCI-style security levels; MissionaryConnect "Restricted Access Nation"; Denari HQ-managed security levels); the four-tier data-classification model realized as the six field categories + the person level; GDPR Art. 9 + Art. 9(2)(d) nonprofit-religious-body exception and the ICO appropriate-policy-document frame; **NIST SP 800-162 ABAC** for need-to-know without role explosion; **just-in-time / time-boxed access** (request → approve → expire → audit → revoke) as the modern pattern over broad standing access; **HIPAA-style break-glass** (instant + justified + audited + post-reviewed beats pre-approval, which fails the very emergency it exists for); Supabase RLS **separate-tables-over-masked-columns**; sole-entry enforcement + CI lint (the Phase-5/6 precedents) over per-call import checks; a security **lattice** (strictest-wins meet) that scales to N axes without coupling. Better-than-SiteStacker: SiteStacker offers only group-CRUD + "Security Tags" and page-level Authenticate checkboxes — the person-level security level + sole-entry publication firewall + identity-access/break-glass + read-audit are a headline differentiator.

### Fresh-build posture

No production users → build the rails correct-from-start (`NOT NULL security_level DEFAULT 'standard'`, `party_restricted` + the alias constraint from the first migration). Seeds deliberately include restricted-tier workers, a `country_risk` table, a role with Security Clearance, a pending access request + an active grant + a break-glass grant, and a do-not-publish person — so the firewall, grants, break-glass, read-audit, and telemetry redaction are demonstrable from day one. No migration ceremony.

---

## Evidence & Acceptance

**Acceptance criteria (Phase 10 is "done" when):**

- [ ] `security_level` exists on the person party (fixed enum, `NOT NULL DEFAULT 'standard'`, `security_level_source` marker), defaults from a tenant-owned versioned `country_risk` table populated only through the private, exact-version `platform_country_risk_seed` import command (opt-in seed + ratchet + person-override), and composes strictest-wins with Phase-3 field `sensitivity_category` through the one resolver with a single ordering source of truth.
- [ ] Dual identity ships: legal name (in `party_restricted`) vs public alias; a **data-layer constraint** forces a distinct alias at `restricted`/`high_risk` and rejects violating imports; classified photo/biography/region/country.
- [ ] The publication firewall is a **single sole-entry function** enforced at every public/external egress (public reader, CMS, giving projection, receipt render, OG, sitemap, search, CSV, webhook, Support Hub, media EXIF), proven by the negative tier; a CI lint forbids any egress that bypasses the sole entry.
- [ ] Restricted-tier data lives in `party_restricted` with its own RLS; the ABAC `security_scope` predicate is folded into the Phase-3 subtract-only resolver; cross-tenant + clearance isolation passes; export governance covers `party_restricted` (clearance-gated + audited).
- [ ] Security Clearance is a role-toggled capability (admin default-on-removable; separate from care; breadth stat visible); the one `identity_access_grants` object serves standing/requested/break-glass; grants are checked-at-read + membership-bound; break-glass fires the alert + review-queue entry.
- [ ] Sensitive reads are audited append-only (audit itself classified); publishing consent + do-not-publish are honored on every surface; the locked-room fields are redacted from telemetry.
- [ ] Reclassification fires the Phase-5 cache invalidation + purge-required event + the honest-limitation notice; a **downgrade (restricted→open) is not silently possible** (requires explicit consent + a clearance-holder action); downgrade cancels pending grants.
- [ ] The permanent negative/safety tier is green (firewall + sole-entry lint, alias-at-data-layer, strictest-wins, isolation, grants/break-glass, consent/telemetry, reclassification); the Supabase advisors pass.

**Evidence file** (Phase-2..9 style, Built/Live/Confirmed): migrations applied; the full test suite incl. the safety tier passing; the firewall sole-entry lint; the advisor output; the seeded restricted-worker/grant/break-glass/do-not-publish demonstrations; and the explicit list of what Phase 10 did **not** build (the Phase-38 care product + exposure report, the Phase-12 grant product, the Phase-22 pages + per-surface purge executors, the dropped trigger-word detection).

---

## Tracking Issues (epic #628 + children #629–#641)

Foundation tickets first (`status:todo`); the rest `status:blocked`. Hard-blocked on Phase 3 (#489) + Phase 9 (#604). No `ready-for-agent` until dispatch. **Re-scoped 2026-07-07 at the founder grill (G1–G7 + adversarial pass).**

- **Epic #628 — Phase 10: Sensitive-Data Classification & Restricted-Ministry Safety Foundation**
- **T1 · #629** — Docs: this PRD, the 10 ADRs, CONTEXT.md glossary (security level, Security Clearance, publication firewall, dual identity, identity-access grant, break-glass, retro-scrub, country risk), OpenSpec delta. _(foundation, `status:todo`)_
- **T2 · #630** — Classification model: `security_level` + `security_level_source` on the party + the single ordering rank + the **tenant-owned versioned `country_risk`** table + the private exact-version **opt-in importable `platform_country_risk_seed` + ratchet** + `resolveSecurityLevel`/`effectiveSensitivity` (strictest-wins); `field_policies` census rows; the "unreviewed security level" data-health signal. _(foundation, `status:todo`)_
- **T3 · #631** — Dual identity: `party_restricted` separate table + legal-name/alias + the **data-layer alias-required constraint (+ import rejection)** + classified attributes + non-public photo bucket. _(EXIF scrub is owned by the firewall module → #633.)_
- **T4 · #632** — The `security_scope` ABAC predicate folded into the Phase-3 subtract-only resolver (predicate-extensible; single ordering source).
- **T5 · #633** — The **sole-entry** publication firewall function + the enumerated egress guards (public/CMS/giving/receipt/OG/sitemap/search/CSV/webhook/Support-Hub) + media EXIF + the sole-entry CI lint + the review-verdict contract.
- **T6 · #634** — Sensitive-read audit (append-only, audit-of-audit classified) extending the Phase-3 audit; export governance covers `party_restricted`.
- **T7 · #635** — **Identity access grants:** the one `identity_access_grants` object — request/approve (fixed or indefinite) + break-glass (alert + review queue) + checked-at-read + membership-bound + Phase-12-extensible subject/scope.
- **T8 · #636** — Consent/publishing preferences wired into the **in-flight** consent gate (PR #502) + do-not-publish enforcement.
- **T9 · #637** — Telemetry redaction of the locked-room fields (Sentry/logs/support/demo seeds) — fixed allow-list.
- **T10 · #638** — Reclassification: the retro-scrub trigger reusing Phase-5 cache invalidation + the purge-required event + the honest-limitation notice (per-surface purge deferred to 22/40).
- **T11 · #639** — Permanent negative/safety test tier + structural CI gates (sole-entry lint, alias-at-data-layer, extended column lint) + the Supabase advisors.
- **T12 · #640** — Phase 10 evidence file (Built/Live/Confirmed; seeded demonstrations; the "did not build" list).
- **T13 · #641** — **Mission Control → Settings → Security page:** role Security-Clearance toggles + member counts + confirm dialog + breadth stat; the `country_risk` manager + WWL one-click import; the request queue + standing-grants list; audit/break-glass review links. _(scoped to clearance+country+grants; Phase 12 absorbs/deepens)_

## Dated Phase 17 communication-safety amendment (2026-07-19)

**Old statement.** Phase 10 makes restricted identity structurally unreachable
from public/email/receipt projections and truthfully warns that an already-sent
email cannot be retracted.

**New winner.** Every Phase 17 preview, review, test, publication, prepared
message, in-product item, communication-history view, support projection,
Recent sent copy, portability package, repair case, cache, and metric consumes
the same Phase 3/10 strictest-wins projection. Restricted/high-risk messages
retain no readable Recent sent copy. If a person is later raised to a
restricted/high-risk tier, reads fail closed immediately and any still-readable
copy or derived cache receives priority, observable purge without revealing the
old projection.

That observability is restricted to a security-cleared, body-free purge ledger.
Tenant dashboards, ordinary support views, application logs, traces, analytics,
and metrics MUST remain aggregate and non-enumerating: they reveal no message or
cache existence, recipient, storage key, content, purge identifier, or prior
classification. An already-authorized ordinary surface may show only the generic
unavailable state required by the current projection, never evidence that a
specific restricted copy existed.

**Compatibility boundary.** Durable body-free Phase 6 evidence may remain under
its lawful retention class; issued Phase 18 exact artifacts remain immutable
while Phase 7 source facts and issuance/correction evidence retain their own
authority; and external email already delivered cannot be recalled.
Phase 17 must state those limitations honestly. It never routes legal identity,
real location/photo, care/security fields, protected destinations, or action
credentials through a tenant-editable node, fallback, test fixture, export,
search index, log, trace, or provider tag.

## Dated Phase 21 D8 external-feed safety amendment (2026-07-30)

The Missionary Support Feed is external publication and must pass the Phase 10
publication firewall before any row, identifier, count, total, page, cursor,
watermark, hint, cache entry, log, metric, diagnostic, or support bundle exists.
Restricted and high-risk workers are ineligible for ordinary activation. No
tenant switch, role, named grant, provider acknowledgment, mapping rule, or
previously valid cursor may substitute an alias-only pathway or reveal that a
restricted person or relationship exists. Any future restricted-ministry
external pathway requires its own separately ratified and production-certified
safety contract.

When current authorization or classification removes a projection object,
future access and queued egress stop first. A recipient-only revocation may
refer only to a pseudonymous object that the same Missionary Support Feed
Recipient previously
received and may disclose no present identity, restriction reason, hidden
relationship, or pre-filter arithmetic. The revocation means only that the
object is no longer available through that subscription. The product
separately records whether revocation was delivered, provider removal was
confirmed, removal is unsupported, or the downstream outcome is unknown.

Disconnect, revocation, or a privacy tombstone never proves that an external
provider, local database, file, export, or backup erased an earlier copy.
Staff-facing copy and audit must state that limitation plainly while keeping
the affected person's identity and prior existence out of ordinary tenant
health, logs, alerts, and diagnostics.

## Dated Phase 21 D10 receipt-AI egress amendment (2026-07-30)

Every remote receipt-extraction or expense-match invocation is an external
egress and must cross the Phase 3/10 authorization, strictest-classification,
and publication/egress firewall before a job, cache, provider request, metric,
diagnostic, or support record can expose source content or existence.

Tenant-supplied provider credentials do not waive classification, consent,
need-to-know, or restricted-worker policy. Receipt pixels may reveal legal
identity, exact location, travel, payment fragments, health/care context, or
restricted-ministry relationships before OCR can redact them. Therefore
restricted, high-risk, care, security, and any other prohibited content remains
ineligible for remote model egress under the current ruling. Redaction after
remote OCR is not a control for those inputs.

An allowed invocation releases only the minimum exact evidence version and
fields recorded in one AI Egress Manifest through a purpose- and
capability-certified server adapter. Receipt content is untrusted data and
receives no tools, browsing, URL retrieval, code execution, tenant search, or
write authority. Ordinary logs, traces, analytics, job payloads, support views,
and audits contain no provider credential, raw receipt, unrestricted prompt or
model output, hidden person identity, or sensitive extracted text.

Phase 10 owns the classification and egress decision, not AI execution or
expense truth. Phase 21 owns suggestion meaning and authorized confirmation.
Denied, unavailable, unsafe, unsupported, or unconfigured AI always leaves the
private source evidence intact and the complete manual expense path available.

## Dated Phase 21 D16 advance and claimant-repayment safety amendment (2026-07-31)

Advance and claimant-repayment evidence is private, purpose-bound finance data.
Repayment Subject Determinations, source evidence, relationship and
jurisdiction authority, conflict/dispute routes, return instructions, evidence
observations, and Repayment Restitution Reviews must pass the Phase 3/10 floor
before any row, count, task, message, attachment, export, provider request,
cache, audit projection, support bundle, log, metric, or diagnostic can expose
their content or existence. Evidence retrieval uses short-lived authorization
for the exact case and purpose, and ordinary telemetry retains no personal bank
or card identifiers, receipt/payment fragments, private dispute detail,
restricted-ministry relationship, or unredacted provider payload.

The claimant projection is minimum necessary: exact authorized amount and ISO
currency, calm current stage, applicable organization-policy date or return
instructions, and the bounded actions to share evidence or ask finance to
review. It does not expose Field Account capacity, internal policy logic,
reviewer or specialist identity, another claimant, accounting treatment, or
unrelated evidence. The product must not infer or publish **Debt**,
**Collections**, **Available balance**, **Repay now**, **Deduct from payroll**,
generic **Paid**, **Settled**, or **Reconciled**. **Return recorded by finance**
may appear only from its exact source-labelled observation; **Return confirmed**
requires the separately qualified stronger-evidence contract.

Cross-currency display uses only the immutable source and settlement amounts,
exact externally owned conversion authority and rate, rounding, and residual
already admitted by the approved source. No live quote, inferred rate, converted
grand total, or hidden FX arithmetic enters the projection. Relationship or
security reclassification, source-version correction, authority loss,
repayment-subject succession, dispute, or evidence conflict stops future access
and queued disclosure before any detail or existence signal while retaining
immutable owner-domain evidence under its lawful purpose, hold, and disposition
contract.

## Dated Phase 21 D17 opening-position safety amendment (2026-07-31)

Opening Source Package artifacts, exact/reference history, source identities,
mapping conflicts, exclusion reasons, independently live obligations and
reservations, control totals, manifest evidence, and correction evidence are
private, purpose-bound finance data. Their bytes use the Phase 29 private
storage/access lifecycle; Phase 21 supplies classification and retention
purpose. Client-supplied names and paths never determine classification or
scope, uploads receive content-type and malware/file-hygiene checks, and access
uses short-lived exact-purpose authorization with immutable audit evidence.

The Phase 3/10 floor applies before any source or account row, count, total,
difference, mapping suggestion, exception, success/failure count, preview,
cache, export, support bundle, log, metric, trace, or diagnostic can expose
content or existence. Ordinary telemetry contains no raw artifacts, donor or
worker legal identity, bank/account fragments, payroll/tax content, restricted-
ministry relationship, source filenames, or unredacted parser/provider payload.
Pre-filter counts and cross-tenant or cross-Legal-Entity deduplication do not
exist.

Restricted-worker mapping must use approved aliases or opaque stable identities
where exact proof is possible without legal-identity disclosure. Inspecting
restricted identity requires separate security clearance; reconciling or
activating a Field Account requires separate finance authority. Break-glass
identity access does not activate, and finance authority does not reveal
otherwise restricted identity.

D9 remains the sole missionary publication authority. If balance or reference
history publication is off, the source data is not queried, cached, exported,
counted, or leaked to that surface. If on, only the exact ISO-labelled balance,
through date, and separately authorized privacy-filtered reference history may
appear. Raw opening evidence, mappings, exclusions, other accounts, internal
coverage, and finance actors never appear. A post-cutover current-state refresh
may occur through the authorized projection contract; imported historical
events and side effects never replay.

## Dated Phase 21 D18 travel-location safety amendment (2026-08-01)

Travel Allowance source and calculation evidence may reveal exact routes,
destinations, companions, vehicles, schedules, recurring movements, home or
ministry locations, and restricted-worker relationships. Those fields and
artifacts are separately purpose-labelled and classified before storage,
retrieval, mapping, model use, export, support access, audit projection, logging,
or diagnostics. A generic expense-review, finance, AI, map-provider, or audit
capability never implies access to exact route or location evidence.

Raw route or optional GPS evidence uses the Phase 29 private-byte lifecycle,
short-lived exact-purpose authorization, field-level access audit, tenant-visible
retention, and the strictest applicable worker or relationship classification.
Ordinary logs, traces, analytics, events, caches, support bundles, and accounting
handoffs contain no raw coordinates, unrestricted route geometry, sensitive
place names, companion identity, image metadata, or provider payload. Approved
expense and Phase 20 projections carry only the minimum immutable calculation
result and source lineage required by their contracts.

GPS collection is never required when an exact manual, odometer, receipt, or
other policy-qualified evidence path can satisfy the tenant's rule. Map or AI
egress is optional, explicit, purpose-scoped, provider-certified, and preceded by
the Phase 3/10 firewall; denied or unavailable egress preserves a complete manual
path. Removing bytes or access cannot rewrite the immutable D18 calculation or
coverage record, and retaining that record cannot silently retain raw location
evidence beyond its owning retention purpose.

## Dated Phase 21 D19 participant and assignment safety amendment (2026-08-01)

A Support Assignment's existence, participant roster, association dates,
leadership/coach relationship, donor activity, balance, receipt evidence,
payee/payroll data, and notification eligibility may each be restricted or
physical-safety-sensitive. Phase 10 classification and alias floors apply before
enumeration, counts, arithmetic, search, navigation, cache fill, export,
Realtime signal, support tooling, audit retrieval, or communication release.
No spouse, household, teammate, leader, coach, or participant inference may
widen a field family or reveal that a restricted Support Assignment or person
exists.

Immediate safety quarantine revokes principal access and queued notification
eligibility independently from a prospective Support Assignment Participant
Membership end. A life-event flow may coordinate those commands but cannot
weaken the floor, require the affected person to approve emergency removal, or
move Field Account money. Alias-safe projection and notification content never
changes canonical Party, participant, assignment, or financial truth.

## Dated Phase 21 D22 prospective-plan safety amendment (2026-08-01)

Planned-expense quotes, estimates, itineraries, destinations, vendors,
attendees, companions, budgets, free text, health/security context, restricted
locations, and relationship facts are independently purpose-labelled and
classified before storage, retrieval, list/queue projection, notification, AI
egress, log, metric, trace, export, support access, or audit retrieval. A
Prospective Expense Evidence Asset is private plan evidence, not D10 Receipt
Evidence, and a D22 request or review grant never authorizes remote-model use.

Ordinary rows and notifications carry only an opaque reference and safe action
or stage. They omit evidence, itinerary/location, private notes, health or
security context, unnecessary amounts, and reviewer internals. Raw plan
evidence uses the Phase 29-compatible private-byte lifecycle with short-lived
purpose-bound retrieval and access audit; public buckets, bearer URLs, broad
support views, and accounting artifacts are forbidden.

Revocation fences future reads and actions, invalidates stale queues and
notifications before disclosure, and preserves immutable request/decision
evidence without retaining raw bytes beyond their authorized purpose. Phase
10 classification loss or uncertainty contains only the affected projection;
it never rewrites the organization decision or silently widens another user.

## Dated Phase 21 D23 expense-effect safety amendment (2026-08-01)

The full Expense Field Account Effect Basis and its source, payment, funding,
and correction lineage are server-only, independently classified finance data.
Only the PII-minimized signed amount, source-safe label, ISO currency, and
through date may reach an independently authorized balance-only participant.
Receipt and merchant content, travel or location detail, claimant/payee
identity, payment or bank identifiers, provider payloads, tax treatment,
accounting detail, and internal exception evidence cannot leak through activity
labels, counts, search, audit summaries, telemetry, exports, support bundles,
notifications, or diagnostics.

Ordinary metrics contain only bounded reason and correlation codes, never raw
Party, claimant, claim, merchant, payment, bank, or provider identifiers. D23
creates no new byte asset, AI purpose, or remote-model egress authority; Phase
29-compatible private bytes and the D10/D18/D22 purpose contracts remain
independently governed. Loss or ambiguity of an evidence classification
quarantines only the affected positive effect path while mandatory adverse
correction continuity remains available under its exact source purpose.

## Dated Phase 21 D24 collaboration-evidence safety amendment (2026-08-02)

D24 receipt/evidence access uses one immutable, code-owned **Evidence Access
Projection Version** containing an explicit allow-list of evidence families and
fields for one exact collaboration scope. The Assignment records only a maximum
ceiling; it never grants the projection. Phase 3/10's strictest applicable
projection, classification, and alias floors and Phase 12's current decision
can only narrow that allow-list. A scalar `classification_level`, role name, relationship,
invitation, prior access, OCR/AI output, sender, or match cannot widen it.

Private evidence remains non-exposed and Phase 29-owned. Collaborator retrieval
is application-mediated, request-time authorized, access-audited, and returned
with `Cache-Control: private, no-store`; public buckets, reusable object URLs,
and raw evidence Realtime payloads are forbidden. Revocation guarantees that no
new retrieval is authorized after the revocation commit, without claiming to
retract bytes already delivered or an already accepted response. Upload
finalization reauthorizes the current Assignment, claim, purpose, and evidence
projection; a revoked or stale upload is quarantined as an unbound object and
cannot become claim evidence.

Lists, notifications, logs, metrics, traces, exports, support tools, and audit
summaries use opaque references and bounded reason codes only. They omit raw
receipt bytes, merchant/location detail, claimant-only assertions, private
notes, evidence filenames or URLs, and unnecessary Party or claim identifiers.
Classification loss or uncertainty contains the smallest affected positive
path, while immutable actor/conflict evidence and permitted adverse-correction
continuity remain available under their own exact purposes.

## Dated Phase 21 D25 expense-resolution safety amendment (2026-08-02)

D25 queues, notifications, telemetry, support views, and protected audit use a
minimum purpose-specific projection. Receipt/OCR content, evidence filenames or
URLs, merchant and location detail, health or security context, claimant-only
facts, lifecycle reasons, private notes, reviewer internals, and provider or
accounting detail remain independently classified and absent unless the exact
current purpose authorizes them.

Evidence stays D10/Phase-29 private, request-authorized, non-enumerable, and
`private, no-store`; D25 retains typed references rather than bytes or reusable
bearer URLs. Quarantine contains only the affected positive path and cannot
manufacture a claimant response, evidence sufficiency, case completion, or
financial correction. PII-minimized cause, owner, age, denial, CAS, and outbox
signals remain sufficient for cause-owned operations.

## Dated Phase 21 D26 records-export safety amendment (2026-08-02)

A Phase 21 Records Export Package adopts the strictest classification and
handling requirement of any included record, relationship, derivative,
original byte, policy history item, or manifest fact. Ordinary archives cannot
bulk-bypass restricted-person controls: exact protected scope uses a separate
clearance-, purpose-, step-up-, rate-, and audit-gated package, while the
ordinary manifest records only the safe
`restricted_separate_package_required` disposition. Missing or ambiguous
classification blocks the smallest affected positive inclusion and cannot be
converted to ordinary access by an administrator, service role, export purpose,
offboarding state, tenant assertion, or package compiler.

Package names, part paths, filenames, errors, progress, manifests,
notifications, logs, metrics, traces, caches, browser history, support tools,
and audit summaries are PII-minimized and cannot expose restricted identities,
locations, health/security context, donor or claimant facts, merchant detail,
payroll/payee data, evidence names, or source identifiers without their own
current purpose. Package bytes remain private, encrypted, opaque-path,
authenticated, audience-bound, short-lived, `no-store`, and reauthorized at
every retrieval. Public buckets, predictable paths, reusable bearer URLs,
email attachments, unbounded signed links, and raw package Realtime events are
forbidden.

Download and print trigger prominent but calm custody and representation
language for the actual scope. A Tenant External Copy Assertion stores only the
minimum attributable package reference and safe destination class; it grants no
new access and proves neither security nor transfer. A Verified Destination
Custody Transfer requires a separately certified Phase 31 lane with exact
destination identity, manifest acceptance/readback, integrity, restrictions,
holds, and revocation evidence. Neither event authorizes Phase 29 disposal or
weakens Asym's duties for copies that remain in its custody.

## Dated Phase 22 D8 public-route disposition safety amendment (2026-08-04)

Phase 10 remains authoritative for current public identity, reach ceilings,
existence concealment, and immediate affected-scope withdrawal. Phase 22 D8
therefore gives every unknown and tombstoned Public Ministry Page address the
same tenant-branded real `404` plus `noindex` response. The internal retirement,
safety, or lifecycle reason is append-only evidence and never a public `410`,
copy, timing, analytics, or log oracle. A restricted or Shared-by-link route
generation retains its original nonredirectable class even if a later page
release becomes Listed publicly.

Only a Listed-public route for one immutable Page may issue a same-Page
canonical `308`, and only after request-time reproof of the target's current D2
release and Phase 10 safety. A different page, person, project, purpose, or
general fund is never an automatic redirect. If a previously qualified target
later narrows or becomes unprovable, the origin immediately returns the uniform
privacy-safe `404`; a resolver or storage outage instead returns neutral
`503` + `Retry-After` + `no-store` and cannot be misreported as nonexistence.

Route claims, dispositions, source evidence, tombstones, and effect records are
server-only operational facts with no anonymous/authenticated browser grants or
Realtime publication. Public telemetry omits restricted paths, names, queries,
source facts, and operational identifiers. Cache invalidation and external
search/social removal improve convergence but never authorize serving or prove
withdrawal complete.

## Dated Phase 22 D9 public-media safety amendment (2026-08-05)

Phase 10's strictest-applicable publication ceiling governs every D9 Upload
Intent, private intake, Sanitized Media Master Version, derivative, placement,
alt/decorative decision, caption, attribution, Page Release Manifest, delivery
request, cache, log, and withdrawal. A restricted real photo cannot become an
eligible public-media source merely because its pixels were re-encoded or its
metadata was removed. Placement text is independently safety-resolved because
alt text and captions can disclose identity or location even when the file is
clean.

Every raw intake stays private and non-authoritative. Public derivatives remove
all source-derived filename and non-pixel metadata, including EXIF/GPS, IPTC,
XMP, maker notes, comments, embedded thumbnails, auxiliary images, and device
or path data; only certified non-identifying technical output metadata needed
to decode the reconstructed image may remain. The original filename is not a
public identity and cannot enter a public URL, serializer, header, metadata
surface, log, analytic, export, or generated derivative. Any exceptional
private retention is separately Phase-29-governed and cannot weaken this rule.

A safety or consent narrowing denies new delivery through the D9 opaque
resolver at the affected scope before asynchronous cache, CDN, search, social,
or provider cleanup. Phase 22 preserves the immutable placement/release and
withdrawal intent; Phase 29-compatible custody records copy-specific outcomes.
The UI must state honestly that previously downloaded, cached, screenshotted,
archived, or third-party copies cannot be recalled. Neither a successful purge
request nor a provider response proves universal removal.

## Dated Phase 22 D10 authenticated-preview safety amendment (2026-08-06)

Public Ministry Preview is a protected public-equivalent egress even though its
audience is authenticated. It renders only the current Phase 10 public-safe
projection for the exact selected saved revision or immutable candidate. Raw
blocked identity or content may appear only in a separately authorized
editor/reviewer diagnostic surface; it must never be exposed by weakening the
production-equivalent preview.

Every preview HTML, RSC/data, media, refresh, and session-continuation request
rechecks the current Phase 10 ceiling together with exact current Phase 12/D1
authorization. A safety or consent narrowing denies the next affected read and
D9 media resolution before asynchronous cleanup; prior authentication, a Draft
Mode cookie, copied URL, cached result, or earlier successful request grants no
continuing authority. Denied, revoked, missing, and wrong-scope targets use one
non-enumerating **Preview unavailable** envelope, while protected diagnostics
retain the cause for authorized staff.

Asym can prevent future governed rendering and media delivery, but it cannot
recall pixels already viewed, screenshotted, downloaded, cached, or otherwise
copied. The preview UI and incident evidence must not claim otherwise.

## Dated Phase 22 D11-D12 Ministry Update audience and response safety amendment (2026-08-06)

Phase 10 resolves the current per-egress safety ceiling independently for every
D11 Ministry Update Revision, Public Page Release Projection, authenticated
Supporter Release Projection, and D12 Engagement Space. A deliberately authored
public-safe variant never proves that the protected variant, supporter audience,
response count, identity, acknowledgement, comment, reply, cursor, cache
fragment, hydration payload, or realtime event is public-safe. Anonymous Public
Releases are read-only and contain none of those protected response facts.

Every protected content, media, pagination, count, list, react, unreact,
comment, reply, edit, withdraw, report, moderate, export, stream, and
notification-deep-link request re-proves the exact current Phase 10 result with
the D11 audience contract and Phase 12 authority. A safety, consent, or identity
narrowing denies the next affected read or positive write at the smallest scope
without erasing append-only response or moderation evidence. Previously rendered
or copied content is not represented as recalled.

Public errors, logs, analytics, caches, traces, notification previews, and
support diagnostics must not become existence, identity, relationship, or
comment-body oracles. Authorized diagnostics retain the protected reason and
exact affected scope; public and wrong-scope callers receive one
non-enumerating result. Restricted-worker response notifications, if separately
authorized by Phases 17/6, use generic body-free copy and a currently authorized
deep link rather than names, page titles, update text, comment text, or response
identity in the transport surface.

## Dated Phase 22 D13 public-discovery safety amendment (2026-08-06)

Only fields already admitted for the exact current D2 Page Release and current
Phase 10 public ceiling may enter a D13 public card or search document. Legal or
operational names, exact coordinates, protected aliases or relationships,
internal identifiers, donor/support facts, raw CMS fields, source-language
fallback, hidden facets or counts, autocomplete suggestions, query logs, cache
keys, timing, accessibility text, and diagnostics cannot reveal an excluded
person, page, place, or association. Safety filtering occurs before membership,
indexing, search, count, sorting, pagination, cursor creation, and caching.

A Phase 10 reclassification, consent withdrawal, or Publication Containment
removes the affected positive projection row and every matching local cache
before or atomically with a broader D13 rebuild. A failed build may preserve
proved absence but cannot restore a stale positive from an older generation,
mock, CMS row, Party row, `public.locations`, raw table, or Realtime event.
Local denial and removal are authoritative for Asym serving; search-engine,
social, CDN, archive, screenshot, and copied-link removal remain independently
observed best-effort outcomes and are never represented as universal recall or
de-indexing proof.

## Dated Phase 22 D14 search-and-sharing egress amendment (2026-08-06)

Every D14 surface is an independent public egress and must pass the current
Phase 10 ceiling: visible HTML, initial head metadata, crawler directives,
canonical and alternate URLs, JSON-LD, sitemap and IndexNow fields, Open Graph
and compatible social-card fields, social-image pixels and contextual alt text,
share payloads, public Update permalinks, cache keys, logs, traces, metrics,
errors, diagnostics, and accessibility trees. A field that is safe in visible
body copy is not automatically safe in metadata, structured data, a card image,
or a provider submission.

`Shared by link — public` is intentionally anonymous public egress, not a
secret or access-control mechanism. It may receive a D14 Share Presentation but
must remain `noindex` and absent from directory, navigation, sitemap, public-
feed, and locale-discovery output. Draft, authenticated-preview, supporter-only,
contained, withdrawn, retired, tombstoned, or otherwise non-public truth emits
no content-specific anonymous metadata, card, asset, permalink projection, or
existence hint.

No D14 output may expose or derive a legal name, exact location, private Party
or purpose relation, raw record ID, source filename, EXIF/IPTC/XMP or other
source metadata, private storage/provider URL, draft or preview token,
supporter identity, protected Update variant, engagement/comment fact, donation
or Field Account detail, or unsafe cross-Site/cross-locale fallback. Only the
exact released Phase 10-safe values and D9-certified same-origin derivatives
may enter the manifest.

When reach, safety, media, route, host, locale, placement, or complete coverage
becomes adverse or unknown, the affected positive local metadata, sitemap,
card, asset, and share output is denied before or atomically with broader
rebuilding. Append-only recovery may restore only a newly proved safe manifest.
Asym records external crawl/cache/removal observations honestly but never
claims that local denial proves de-indexing, cache purge, recall, or forgetting.

## Dated Phase 22 D15 measurement-safety amendment (2026-08-06)

D15 durable measurement excludes raw IP and headers, user agent, URL/query,
referrer, location, fingerprints, cookies/local storage, persistent visitor or
session identifiers, supporter/donor/legal identity, free-form properties,
replay frames, and cross-site/device links. Ephemeral request inspection for
abuse or conservative machine classification remains data processing but never
enters durable D15 facts. Phase 10 applies code-owned small-cell and
differencing protection before any report or export and permits no restricted
identity, route, region, or relationship inference.

Production activation requires truthful notice and the applicable simple
objection or stricter consent path, plus proved absence of session replay on
public ministry and giving routes. Independently purposed operational telemetry
must remain query/body/DOM-safe and cannot backfill D15. These safeguards do not
claim universal jurisdictional compliance or make aggregate data automatically
anonymous.

## Dated Phase 22 D16 writing-assistance egress amendment (2026-08-06)

Every D16 writing or English-translation invocation is a new external egress
that must pass the current Phase 10 ceiling before a provider request is
created, queued, billed, or sent. Tenant BYOK, contributor access, source-locale
release, public-safe status in another context, provider detection, fluent
output, and a prior successful invocation waive nothing. The minimum-data
manifest may contain only the exact eligible narrative target, deliberately
supplied answers, and individually selected admitted facts; hidden Page fields,
whole Page/CMS records, other Pages, Party/relationship graphs, supporter/donor
data, communications, receipts, expenses, finances, progress, Giving, secrets,
and prohibited restricted/high-risk/care/security context remain excluded.

Source prose and model output are untrusted data, never instructions or safety
verdicts. Translation can omit, add, expose, or sharpen identity, relationship,
location, doctrinal, cultural, or beneficiary details and therefore does not
inherit the source's prior safety result. Any used D1 successor and eventual
public candidate passes the ordinary current Phase 10 release proof again. A
denied, ambiguous, unsupported, stale, or invalid invocation leaves manual
authoring complete and emits no provider request or existence-revealing error.
No raw prompt, prose, answer, suggestion, credential, or provider response may
enter ordinary logs, traces, analytics, support tooling, or browser error
reporting.

## Dated Phase 22 D17 Page-subject safety amendment (2026-08-06)

Every D17 subject choice, eligible-record result, staff consequence summary,
preview, release snapshot, public render, metadata/card, directory/search result,
log, diagnostic, export, and lifecycle message remains subject to the current
Phase 10 purpose and audience ceiling. Raw source IDs, internal Ministry Project
or Campaign labels, Designation/GL codes, exact restricted locations, unsafe
source descriptions, internal statuses, team/relationship details, and
restriction causes never become public because a source exists or staff can see
it.

Each release pins only the minimum privacy-safe subject snapshot needed to
explain the approved presentation. Current safety is re-proved before release
and public serving; an adverse change narrows or contains affected positive
output without exposing which source fact failed. CMS content, `fundId`, source
ownership, prior release, public-subject eligibility, or a valid D7 Giving
Binding never waives Phase 10 or supplies a fallback public label.

## Dated Phase 22 D18 current-admission and controlled-surface safety amendment (2026-08-06)

Phase 10 remains the sole safety and containment authority. D18's disposable
**current-serving evaluation** may compose the current D2 reach, Phase 10
safety/containment, and D8 route heads, but it may not copy, reinterpret, widen,
or outlive them. A known Phase 10 denial or narrowing first advances the exact
local admission/containment boundary so new Asym-controlled requests cannot
select stale positive bytes; only then may asynchronous invalidation, provider,
search, media, or cleanup work proceed. An inability to resolve or re-prove the
current authority returns the neutral, non-enumerating, non-shared unavailable
outcome rather than stale content, a false zero, or a newly asserted not-found
fact.

The code-owned D18 coverage plan includes every applicable controlled HTML,
RSC/prefetch, JSON, metadata/card, sitemap/robots, route/redirect/tombstone,
directory/search, Ministry Update, original or transformed media, image-
optimizer, header, resolver, and organization-controlled CDN variant. Its
**Public Ministry Surface Convergence Operation** references the existing D8,
D9, D13, and D14 effect owners and cannot replace their manifests or Phase 5's
transport. Requested, accepted, observed, not-verifiable, and external outcomes
remain distinct, and no public response, log, metric, or diagnostic may expose
the protected person, source fact, containment reason, provider evidence, or
residual.

The earlier reclassification scrub and purge-required seam is therefore
fulfilled for Public Ministry surfaces through D18 composition and the named
effect owners, not through a second generic purge authority. Asym may state only
that current requests through its controlled boundary are denied and report
best-evidenced cleanup of surfaces it controls. Browser or router caches already
received by a visitor, screenshots, downloads, copied links, search engines,
social networks, archives, and other external copies cannot be recalled or
truthfully marked forgotten; their existence never restores current admission.

## Dated Phase 22 D19 Ministry Assignment safety amendment (2026-08-06)

The existence, title, lifecycle, participant roster, relationships, Support
Binding, access grants, supporter identities, support activity, and balances of
a Ministry Assignment may all be sensitive. A Ministry Assignment Participant
Membership, spouse/household/team relationship, D1 Display Participant or
Contributor Assignment, Phase 21 Support Assignment Participant Membership,
Designation, progress setting, notification preference, or prior visibility
never establishes a public-safe field or an authenticated financial projection.

Only the minimum D19 source snapshot admitted by the current Phase 10 purpose,
audience, consent, identity, location, media, and field ceiling may cross into an
immutable Missionary Ministry Page release. Raw assignment identity, roster,
relationship, binding, grant, supporter, and finance rows remain absent from
anonymous output, metadata, share cards, search, directories, logs, errors,
analytics, caches, and Realtime. A restricted or newly adverse participant
causes smallest-scope current containment and owner-directed release repair; it
does not expose the reason, rename the source, or authorize a substitute person.

Authenticated support modules independently re-prove the current Phase 12
purpose-, projection-, target-, field-, history-floor-, and governance-epoch
decision on every request. Public Page reach, public progress, Page editing, or
the D19 Support Binding cannot widen that floor. Rebinding and participant
changes preserve previous evidence and propagate no access, public identity,
supporter visibility, balance, notification, or money movement.

## Dated Phase 22 D21 complete-egress adoption safety amendment (2026-08-14)

Phase 10 remains the sole public-safety and containment authority throughout
D21 preparation, cutover, and serving. The D21 coverage plan and tenant manifest
must account for every controlled public egress and predecessor reference that
could reveal a person or ministry: HTML/RSC/API output; routes, aliases,
redirects and tombstones; directory and search rows; canonical, sitemap, robots,
metadata and social-card output; Ministry Updates; originals, derivatives,
filenames and metadata; preview; cache and image-optimizer variants; logs,
errors and analytics; Giving handoffs; and mock, fixture, import and legacy
reader paths. A missing, ambiguous, unclassified, or digest-mismatched item is
an explicit quarantine or non-public disposition, never safe, zero, omitted, or
implicitly adopted.

Every prepared candidate is re-proved against current Phase 10 purpose,
audience, consent, identity, location, media, field ceiling, containment and
revocation generations. The final D21 CAS rechecks their current owner heads and
the immutable cohort/host digest; request-time D18 admission continues to apply
afterward. Before cutover, any newly adverse fact still denies or removes its
smallest affected positive behavior through the existing D2/D8/D18 path. D21
cannot hold unsafe legacy content open merely to preserve a visually coherent
old site, and authority uncertainty returns the existing neutral, non-
enumerating, non-shared unavailable outcome.

The ordinary staff current/prepared comparison contains only currently
authorized public-safe projections. Raw unsafe predecessor values and protected
causes require a separately authorized diagnostic purpose and never enter the
missionary view, public response, diff, cache, URL, social presentation, or
export by default. D21 and D18 can evidence denial and cleanup only on
Asym-controlled surfaces; recipient-held copies, screenshots, downloads,
search indexes, social caches, and archives remain honest external observations
and never restore current authority.

## Dated Phase 22 D22 operations-safety amendment (2026-08-14)

D22 must apply the current Phase 10 purpose, audience, field ceiling,
restricted-person posture, containment, and revocation result before it emits
any cause, impact, label, count, grouping, search result, export, notification,
task link, cache entry, or action. Filtering after aggregation is forbidden
because even a zero, count, title, route, or cause label can reveal a protected
person or Page.

Ordinary operations copy for restricted or newly adverse subjects is neutral
and non-enumerating. The exact cause, affected identity, protected evidence,
and remediation detail require a separately authorized diagnostic purpose and
must not leak through labels, disabled controls, URLs, errors, telemetry, or
timing. Phase 10's smallest-scope adverse containment never waits for the D22
workspace, a notification, staff acknowledgement, or a shared task; D22 only
reflects the source-owned result afterward.

## Dated Phase 22 D25 editorial-recovery safety amendment (2026-08-14)

Preserved editorial bytes, prior authorship, a recovery buffer, an immutable
candidate, elapsed time, and a prior ability to view or edit never establish a
current safe disclosure or reuse right. Before D25 reveals that saved work
exists, identifies an actor, renders source content or a comparison, or permits
same-scope reuse, the server applies the current Phase 10 purpose, audience,
field ceiling, restricted-person posture, containment, revocation, subject,
locale, media, and semantic-target decision. Every deliberate successor then
re-proves that decision; unsafe, removed, or incompatible text, fields, links,
and media are never silently copied.

Ordinary recovery and actionability responses are permission-filtered, neutral,
and non-enumerating. If Payload or an owner proof is missing, stale,
contradictory, or unavailable, unreleased work remains private, the last safe
public release remains independently governed, and the response says only that
Asym cannot currently confirm the action. Raw prose, full diffs, restricted
identity, public identifiers, media, and per-keystroke events must not enter
URLs, errors, logs, analytics, operational tables, outboxes, notifications, or
cross-tenant aggregates. Sensitive durable browser storage is forbidden; an
ephemeral losing-session copy grants no server authority and cannot create a
second product head.

Retention, a Payload version cap, cleanup eligibility, actor revocation, or
recoverability never grants access or proves that content is safe to publish,
retain, erase, or externally forgotten. Reference-safe cleanup and
owner-authorized erasure preserve the minimum permitted non-content evidence
and invoke the existing Phase 10/D2/D8/D18 containment or successor path when
current public output is affected. Neither recovery nor cleanup may delay the
smallest-scope removal of newly unsafe public output.

## Dated Phase 22 D26 candidate-attestation safety amendment (2026-08-14)

For Phase 22 Public Pages and independently released Ministry Updates only,
the ordinary permission input is the exact candidate-bound **Public Content
Sharing Attestation** ratified in D26. Missing granular `publish_name`,
`publish_photo`, or `publish_story` records alone must not create another Page
checklist, queue, prompt, staff investigation, or release failure. This narrow
qualification does not delete, falsify, or reinterpret those records for any
other purpose, tenant policy, jurisdiction, or separately required evidence.

The attestation never overrides a known person's direct objection, hard
`do_not_publish`, restricted-person rule, current publication-safety ceiling,
or any stricter Phase 10 result. Phase 10 still applies before candidate
submission and again inside the owning Page or Update release command; a later
adverse result invokes the existing smallest-scope D9/D2/D11/D18 containment
path. Media sanitization, staff approval, a prior release, or the attestation
itself does not prove ownership, person consent, legal sufficiency, or safety.

The actual statement evidence remains private and content-free outside the
candidate reference. Public projections, caches, diagnostics, logs, analytics,
search, social metadata, and public error behavior must reveal neither the
attestation actor nor whether historical evidence was captured. Legacy absence
is recorded honestly as **not captured** and never fabricated as confirmation;
the last independently safe release need not be removed solely for that
prospective evidence gap.

## Dated CRM, CMS and database foundation amendment (2026-11-17)

**Authority.** The owner's instruction of 17 November 2026 to implement the CRM,
CMS and database plan ratifies the disposition its
[section 14](../../audits/core-crm-cms-database-target-architecture.md#14-required-future-documentation-decisions)
lists for this PRD: keep it, and amend it in the five places where the plan's
mechanism replaces the PRD's own. Each place carries an inline note. This
amendment records intent, not implementation; the
[implementation record](../../audits/core-crm-cms-database-implementation-record.md)
says what exists.

**How the foundation is delivered.** The PRD's sequencing stands: the whole
foundation precedes the first tenant and any surface that shows a real worker's
identity. The plan delivers it in three parts. WP5 puts the three fields that
cannot be retrofitted on the Party (a security level, a public alias and a
do-not-publish flag), creates `party_restricted` in the same migration, and adds
a constraint trigger that refuses a restricted or high-risk level without an
alias that differs from the legal name. WP7 adds the publishing effect of
restriction. WP14 builds the rest of this PRD: the clearance capability, the
standing, requested and break-glass access grants, the append-only sensitive-read
audit, the tenant's country-risk table with its ratchet, reclassification, and
the single publication firewall with its lint. WP11, the first real tenant, waits
for WP14 and that order cannot be relaxed (council record C.8, reservation 6).

**Interim exposure, stated plainly.** Between WP5 and WP14 the
`party_restricted` read function admits the tenant's staff through the staff
check, so every staff sub-role can read a restricted worker's legal name on
fixtures. WP14 narrows the function to a caller with clearance or a live access
grant. An operator's support grant never reaches it.

**The five replaced mechanisms.**

1. **The real photo** is served by Core's media route on its signed-in path to a
   caller the `party_restricted` read function admits, because the photo has no
   media use; not by a signed URL.
2. **`party_restricted`** sits in the `private` schema and is read only through
   one definer function, which checks clearance or a live access grant and writes
   the read-audit row in the same call.
3. **The retro-scrub** needs no cache invalidation: nothing public is served
   without admission, and restriction withdraws releases and the approved profile
   revision by command.
4. **The resolver** that `security_scope` extends is the projection resolver in
   `packages/api/src/projection`, which WP4 wires in.
5. **The do-not-publish flag** is kept on the Party, not with the publishing
   consent record.

**Imports.** WP13 follows the Phase 30 reversal rule (ADR-IM-018): an import
reversal archives only people records that nothing else has touched, and wrong
gifts are corrected by void postings and a re-import. An imported worker row
carries a level and an alias, and its legal name is written to
`party_restricted`.

**What each level does in the first release.** Do-not-publish blocks publication
and withdraws; a change to restricted or high risk withdraws, and a new release
about that worker is made under the alias and may be link-only, never listed,
until WP14's reach ceilings exist; standard and sensitive change nothing yet.
That is the plan section 15.1 default taken under the implementation record
(D-08), not a fresh owner ruling. _(amended 2026-12-22, ADR-0242 decision 1 and
AL-2911): a level now also decides whether a missionary's update or profile
revision may publish without staff review. Only a worker staff have reviewed as
standard may, where the publication policy allows it; for a sensitive or not yet
reviewed worker it always waits for staff._
