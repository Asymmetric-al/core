# ADR-0232: A partners-only update is readable by approved partners of that missionary

**Status:** Accepted on 2026-11-17 by the owner's instruction to implement the
CRM, CMS and database plan ([AL-2688](https://github.com/Asymmetric-al/core/issues/2688)).
The first rule was the plan section 15.1 default ("a donor whose record follows
that missionary"), taken under the implementation record (D-08), not a fresh
owner ruling. The owner replaced it on 2026-11-30 (ADR-0242; see Amendments).

This records target intent. It does not say that anything is built; see the
[implementation record](../audits/core-crm-cms-database-implementation-record.md).

## Context

`posts.visibility` can mark an update partners-only, but nothing defines who may
read one: the donor feed returns public posts and the author's own (audit NR-21).
The signed-in media path needs the same answer, because an image on a
partners-only update must be served only to someone who may read the update.

## Decision

1. **A partners-only update is readable by a person (`Party`) approved as a
   partner of that missionary**, within the update's tenant (ADR-0242). A donor
   to that missionary is approved automatically; anyone else is approved by the
   missionary or authorized staff, or invited by them. Approval can be revoked.
   It adds that reader to those the update's other
   read policies already admit, such as its author; it widens nothing else.
2. **The rule is written once, as a read policy on `posts`.** The donor feed and
   the signed-in media path both rest on it; neither restates it.
3. **Visibility is read on each request.** Changing an update's visibility needs
   no write to its media uses, and a person whose approval is revoked loses access
   at the next request.

## Consequences

- An image on a partners-only update is served only on the signed-in path, to a
  caller whose token can read the update (ADR-0231).
- Email to followers when an update is approved is deferred with the
  communication history model; until then partners see updates in the portal.

## Source

- [Plan, section 6.6](../audits/core-crm-cms-database-target-architecture.md#66-publishing-preview-versions-and-media)
  ("Media delivery") and [section 15.1](../audits/core-crm-cms-database-target-architecture.md#151-decisions-that-belong-to-the-owner)
- Work package WP7
- Related: [ADR-0230](0230-missionary-updates-and-profile-content-are-operational.md),
  [ADR-0231](0231-core-media-custody-and-derived-live-use.md)

## Amendments

### 2026-11-30: Superseded D-08 donor-only default with Epistle-style Party-keyed partner access (ADR-0242)

Superseded by [ADR-0242](./0242-epistle-style-party-keyed-ministry-update-access.md) ([AL-2911](https://github.com/Asymmetric-al/core/issues/2911)). `partners_only` Ministry Update access is keyed to `Party` (portal supporter account) rather than requiring a financial `public.donors` row: financial donors to that missionary are auto-approved, non-donor signups require missionary/staff approval, and missionaries/staff may directly invite supporters by email so they create or claim a login with approved access on a name Core controls (item 61 of #2877, 2 December 2026). The single database/API read predicate for posts and private media (`ADR-0231`) and immediate per-request revocation semantics are preserved.

_(Dated history: the title originally said "readable by donors whose record
follows that missionary", and Decision 1 "readable by a donor whose donor record
follows that missionary (`public.follows`) ... under that donor's own donor
assignment".)_ [AL-3534](https://github.com/Asymmetric-al/core/issues/3534)
tracks Party-based access, approval and revocation. Until that work lands,
the code applies the original donor rule.
