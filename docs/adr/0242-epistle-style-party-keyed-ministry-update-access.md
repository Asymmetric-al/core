# ADR-0242: Epistle-style Party-keyed Ministry Update partner access and privacy controls

**Status:** Accepted (2026-11-30 founder ruling). Supersedes the D-08 engineering default in [ADR-0232](./0232-partners-only-update-audience.md) and reconciles WP7/Phase 22/Phase 25/Phase 28 Ministry Update visibility. Records target product and architectural intent; does not claim runtime implementation. Tracking issue: [AL-2911](https://github.com/Asymmetric-al/core/issues/2911).

## Context

[ADR-0232](./0232-partners-only-update-audience.md) adopted a plan section 15.1 default (D-08, explicitly flagged as not a fresh owner ruling) restricting `partners_only` Ministry Updates exclusively to authenticated users holding a `donor` membership and a financial `public.donors` row with an approved `public.follows` record (`20261127070000_wp7_1_review.sql`).

That financial-donor gate collided directly with both real missionary practice and [Phase 25](../prds/sitestacker-parity/phase-25-donor-dashboard-depth/contracts/experience.md) (_"no financial donor prerequisite... Do not create a financial donor or contribution merely to admit a legitimate nonfinancial reader"_): pastors, family members, church small groups, and committed prayer partners regularly follow a missionary's private updates and pray without giving financially — yet missionaries still require strong control so strangers cannot self-signup and read private updates.

## Decision

Core adopts an **Epistle-inspired, Party-keyed Ministry Update access model** integrated natively with Core's tenant domains, CRM `Party`, Phase 10 safety rules, and unified Supporter Portal:

1. **Public feeds obey tenant and missionary approval channels.**
   - Any visitor may read a missionary's `public` feed subject to the publication and safety approval channels configured by the tenant and missionary (built-in default: `Publish after checks` for non-restricted workers; mandatory safety review or withholding for `sensitive`, `unreviewed_default`, `restricted`, `high_risk`, and `do_not_publish` workers per Phase 10 and the 2026-11-30 public-pages ruling).
2. **Non-public (`partners_only`) feeds key partner admission to `Party`, never requiring a financial `donors` row.**
   - Partner access is evaluated per `(tenant_id, party_id, ministry_assignment_id)` via an approved partner/follow relationship — never forcing creation of a fake donor record or gift to grant read access.
   - Three authorized paths establish an approved partner relationship:
     1. **Financial donors (auto-approved):** A supporter who has given to that missionary is automatically approved as a partner for that missionary's `partners_only` updates (zero extra friction), unless explicitly revoked/removed.
     2. **Self-signup follow request (missionary/staff-approved):** A non-donor supporter signs up on a name Core controls, reached from the organization's website, and requests access to a missionary's updates; the request enters the missionary's approval queue and grants `partners_only` read access only after approval by the missionary (or authorized staff).
     3. **Direct invite by missionary or staff:** A missionary (or authorized staff) adds a supporter's name and email; Core sends a protected invite email from the organization's verified domain (`ministry.org`) whose link opens on a name Core controls, allowing the recipient to create or claim their portal login and immediately gain approved access to that missionary's `partners_only` updates.
3. **Epistle-inspired privacy and delivery controls adapted to Core:**
   - **Digest email cadence:** Approved partners choose their delivery preference (instant, weekly, or monthly digest bundle), governed by Core's Phase 6/17 email spine and consent rules.
   - **Secure-email posture:** Missionaries and tenants may enable (and Phase 10 safety policy may require for sensitive/restricted contexts) notification-only update emails (_"You have a new private update — sign in to read"_) with zero sensitive body text or private photos embedded in the email body.
   - **Unlisted / private-only ("Invisible") mode:** Missionaries or tenants may hide the worker's public feed/profile completely so only signed-in, approved partners can view updates — reinforcing Phase 10 restricted-ministry safety while staying explicit that platform controls complement rather than replace organizational field-security practices.
4. **Single read-policy truth for posts and media.**
   - The `Party`-keyed approved-partner predicate remains written once at the database/API policy seam so the Supporter Portal update feed, update comments/reactions, and signed-in private media route (`ADR-0231`) enforce the exact same live authorization on every request. Revoking partner access or triggering `worker_withheld` removes access on the next request.

## Consequences

- Resolves the contradiction between [ADR-0232](./0232-partners-only-update-audience.md) and Phase 25 without weakening private-update security.
- Allows missionaries to bring their full prayer and financial partner network into one unified, tenant-branded Supporter Portal (`ADR-0245`) without paying for a separate external update tool.
- Requires migrating `public.follows` / partner-access predicates from financial `donor_id`-only joins to `party_id` + `account_links` in [AL-2911](https://github.com/Asymmetric-al/core/issues/2911) while fixing the live `WP7` Phase 10 `sensitive`/`unreviewed_default` auto-approve gap.

## Amendments

### 2026-12-02: Supporters sign up and sign in on Core's own names

The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) moves the sign-up and invite links of Decision 2 from the organization's domain to a name Core controls. The three paths to partner access, their approvals and the organization's own sender address are unchanged.

## Related Decisions

- [ADR-0230 — Missionary updates and self-edited profile content are operational records](./0230-missionary-updates-and-profile-content-are-operational.md)
- [ADR-0231 — Core holds media bytes in private custody](./0231-core-media-custody-and-derived-live-use.md)
- [ADR-0232 — A partners-only update is readable by approved partners of that missionary](./0232-partners-only-update-audience.md) (amended/superseded for `partners_only` audience)
- [ADR-0244 — Managed verified-domain email sending and native mobile field offline](./0244-managed-verified-domain-email-and-native-mobile-field-offline.md)
- [ADR-0245 — Unified Supporter Portal and Commercial Production Readiness Seams](./0245-unified-supporter-portal-and-production-saas-readiness-seams.md)
