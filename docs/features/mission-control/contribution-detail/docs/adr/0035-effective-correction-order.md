# ADR-CD-0035: Order applied corrections by creation time and ID

**Status:** Implementation decision, 2026-12-05 (AL-2973, #2981).

## Context

[ADR-CD-004](0004-adjustment-records-for-corrections.md) calls for one effective fold across readers. The previous sort discarded sub-millisecond precision and preserved delivery order at a tie. This was a function-level robustness defect with no demonstrated live impact.

## Decision

Order applied adjustments by their creation instant at full database precision. At an exact tie, apply the greater ID last using plain string order on the stored lowercase UUIDs. Both SQL receipt functions, `claim_correction_receipt_snapshot` and `check_correction_receipt_claim_current`, use this same key to decide whether a newer correction exists.

## Consequences

Readers supply both the timestamp and the ID. The latest supplied value for each field is stable across read orders. The choice of the greater ID is an implementation convention. The product contract requires agreement across readers and leaves the winner at an exact tie open.
