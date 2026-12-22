# ADR-0211: Distinct-human approval for platform projection widening and single-admin tenant missionary toggles

**Status:** Accepted (Phase 3 A8 / ADR-C, amended 2026-11-30 by founder ruling).

This records accepted target intent for [AL-490](https://github.com/Asymmetric-al/core/issues/490),
not implementation, provider qualification or activation evidence.

## Context

A platform-wide projection change can disclose previously hidden schema fields
across every tenant, while an individual sending organization also needs to
manage which permitted supporter fields its own missionaries can view or edit
without locking out a one-admin organization.

## Decision

Distinguish **platform baseline projection widening** from **tenant-level
missionary field toggles** (2026-11-30 founder amendment):

1. **Platform baseline widening (cross-tenant defaults and newly classified
   fields):** Reuse correction maker-checker primitives with mandatory
   distinct-human separation of duties for every platform-baseline widening.
   Narrow and neutral baseline changes apply immediately with audit. A baseline
   widening creates a pending request; projections retain the old policy until
   a different platform operator who holds the approval permission approves
   and apply succeeds (amended 2026-12-22, see Amendments).
   Switching roles cannot let the same profile/human act as both maker and
   checker.
2. **Tenant-level missionary field toggles (within admitted supporter fields):**
   An organization may granularly toggle visibility and editability of
   permitted supporter fields off or back on for its missionaries. **One
   authorized organization administrator** may apply those tenant toggles
   immediately with identifiers-only audit logging, without requiring a second
   human approver (organizations that prefer stricter governance may optionally
   enable two-person approval). Tenant toggles can never override permanent
   hard-locked safety floors (other missionaries' donors/split lines, anonymous
   donor identities, payment credentials / processor IDs / raw bank error codes,
   staff/member-care notes, or indirect church-remittance members who never
   gave directly).

Classify direction server-side; unknown/ambiguous platform changes and moves
between incomparable donor and missionary surfaces are widening. Recheck a
mandatory base fingerprint and server-owned editable-tuple allowlist on apply;
stale/concurrent decisions fail without publishing. Hard-locked processor and
internal fields cannot widen, and platform-baseline rollback passes the same
classifier and approval. Record identifiers-only audit for every change. _(Dated
history, superseded 2026-11-30 for tenant missionary toggles: the earlier draft
required distinct-human maker-checker approval for every widening without
distinguishing single-admin tenant toggles inside admitted supporter fields.)_

## Trade-offs and rejected alternatives

Reject admin discretion or requester self-approval: one mistaken action would
publish a disclosure. Reject inheriting an optional financial approval mode: it
would weaken this independent floor. Reject reviewing every narrowing: it delays
safe containment. Mandatory review adds latency and pending-state/conflict work
for exposure expansion; immediate restriction preserves a fast safety response.
This is policy change control, not generalized blocking approval for all edits.

## Consequences

Future implementation must prove positive behavior and negative disclosure cases
at the shared boundary, with exact scope, current authority and PII-minimized
evidence. Publication of this record does not complete those qualification tasks.

## Related contracts

- [Amended Phase 3 PRD](../prds/sitestacker-parity/phase-03-minimum-permission-role-scoped-projection-foundation.md)
- [Document authority](../ai/document-authority.md)
- [Foundation change and future tasks](../../openspec/changes/sitestacker-parity/design.md#phase-3-foundation-governance--al-490)
- [ADR identity registry](registry.md)

## Amendments

### 2026-12-22: The approver is a platform operator (ADR-0228)

[ADR-0228](./0228-platform-operators-and-support-grants.md) replaced the `super_admin` role with an operator list. The second person
is therefore a different platform operator who also holds the approval
permission (`permissions.approve_widening`), which is separate from the
permission to propose. _(Dated history: Decision 1 originally said "an
independently authorized super-admin human approves".)_ The rule that two
different people are needed is unchanged.
