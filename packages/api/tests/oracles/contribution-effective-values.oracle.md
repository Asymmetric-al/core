# Contribution effective values

## What this oracle owns

`deriveEffectiveContribution` in `src/admin/contribution-shared/effective-values.ts` derives a legacy gift's current scalars, designation lines and before/after summary from its original values and recorded adjustments. A read preserves the supplied records. Hub, CRM and receipt readers can supply the same records in different orders.

## The contract at a glance

| Adjustments supplied to the fold                                                           | Observation                                                                |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| A CRM amount correction of 259 cents on an original gift of 101 cents                      | The effective amount is 259 cents. The original still says 101.            |
| No correction supplies designation lines                                                   | The fold returns `null`, so the caller uses its staged split.              |
| One correction supplies 40 cents for C and 61 for B, followed by a payment-only correction | Both corrected lines remain in effect.                                     |
| A scalar changes and an allocation is supplied                                             | The summary includes the changed scalar and reports a material difference. |
| Two amounts one microsecond apart, with the newer correction read first                    | The newer amount wins.                                                     |
| Two different amounts at the same instant                                                  | Either amount is allowed. Both reads must return the same amount.          |
| The same rows in reverse read order                                                        | The gift, allocations, change flag and changed-field membership agree.     |
| Three different amounts at the same instant, read in all six orders                        | One amount, the same in every order.                                       |
| The same three, with all three timestamps written alike                                    | One amount, the same in every order.                                       |

## Where it is easy to get wrong

An amount recorded from CRM carries the same authority as an amount recorded from the Hub. An allocation can also outlive a newer adjustment to another field. Returning a default line for an uncorrected gift discards its staged split. Treating an absent field as a reset discards a prior correction. Zero cents and a cleared fund or missionary are values that a record can explicitly supply.

## Laws

- `contribution.effective.latest-correction-wins` owes the latest supplied value per scalar across applied adjustments from every generated source and action. If several suppliers tie at the latest instant for a field, any of their values is allowed. A field with no supplier retains its original value. ADR-CD-004 requires one effective fold, and the bound Contribution Operations Core contract requires the same canonical contribution truth across Hub and CRM.
- `contribution.effective.original-unchanged` preserves the original scalars, every supplied record, including reversed adjustments and nested lines, and the membership of the list the records arrive in. ADR-CD-004 and the contribution corrections requirement preserve original money and allocation truth.
- `contribution.effective.read-order-independent` compares effective scalars, designation lines, the difference flag and the multiset of field names across every order read. ADR-CD-004 requires CRM, Hub, detail and reporting to consume the same effective fold.
- `contribution.effective.single-allocation` owes the staged fallback until an applied correction supplies a designation set. A sole supplied set survives scalar-only corrections. ADR-CD-008 treats the complete designation set as financial truth. The contribution corrections requirement extends corrected allocation truth to staff and donor read models.
- `contribution.effective.changed-fields-match` owes exactly the changed scalar names, each once, and a true difference flag whenever any scalar changes. With no supplied lines, the flag is true exactly when a scalar changes. ADR-CD-004 and the contribution corrections requirement call for explainable original and effective values.

## Model

`planReads` assigns record IDs by input position and derives delivery order from a separate read key. The plan retains integer microseconds. The driver renders timestamps with six fractional digits for even read keys. Odd read keys omit trailing zeros and the decimal point for whole seconds. Read keys divisible by three write the same instant at `+07:00`, and the others at `Z`, so two corrections can be in the opposite order as text and as instants. The integer model is independent of every rendering.

- `owedEffective` finds the suppliers at the maximum integer microsecond for each scalar, then combines their distinct values into the allowed set. It uses neither an ID comparison nor a timestamp parser. Adjustment type and source surface have no role in selecting a value.
- `owedStoredRecords` rebuilds the original data and records from the plan for comparison after the read. It also owes the list handed to the fold: every record, unchanged, compared in ID order so that the order the fold leaves the list in stays free.
- `owedOneTruth` requires agreement between reads. It needs no preferred winner for competing allocation corrections.
- `owedAllocations` finds the supplied sets in each read prefix. Zero suppliers owe `null`, one owes the full set. `allocationSet` sorts copies by all five line attributes for comparison, preserving duplicate lines. Exact predictions stop at the second supplier.
- `owedSummary` compares each independently predicted scalar with its original value. At a tie, the summary must match the actual returned scalars as well as one of the allowed before/after outcomes. Line labels play no part in deciding which scalar names are owed.

## Histories

`appliedHistories` and `mixedHistories` generate up to six records over ten days at microsecond precision. The timestamp generator also favors millisecond zero and microseconds zero and one, so competing timestamps occur in generated histories. Fields can be absent or explicitly supplied. Fund and missionary references include UUIDs, named fixtures, and explicit nulls. Each supplied allocation contains one to three lines. Amounts range from zero through `Number.MAX_SAFE_INTEGER` cents.

The writer supplies its action type and source surface independently to the adjustment RPC. Generated records vary the five supported correction types and the five source surfaces independently of the supplied after-images. The writer's exported surface list and payment-status type are trusted as vocabulary. The exhaustive `priorPaymentStatus` table supplies a distinct starting value for every admitted payment status. The generator and model call no writer, admission or validation logic.

- `writerHistories` adds writer-shaped fixed cases for each surface, including a designation change to a different fund UUID, an explicit clear, a missionary allocation, every admitted payment status, 259 cents, 100,000,001 cents and the maximum safe integer.
- The latest-value and read-order laws each construct the two-record regressions. In one, the later row at microsecond 1 supplies 0 cents and is read before the row at microsecond 0 supplying 1 cent. In the other, both times are zero and the competing amounts are 0 and 1. Reach checks the timestamps and the two distinct applied amounts.
- `foldStates` requires an empty history, late-before-early delivery, a cleared fund, zero cents and a retained earlier field. `storedStates` requires a changed amount, supplied lines and a reversed record.
- `readOrderStates` requires opposite delivery orders, a reversed adjustment, two corrections supplying lines and three distinct amounts at one instant. The two-supplier construction uses distinct sets. The three-way tie supplies 1, 2 and 3 cents. An order and its reverse keep the middle record in place, so the law reads every rotation of both, and each record is read first, in the middle and last. Its three timestamps are written three ways. A second three-way tie writes them alike, as rows from one database are, so a fold that tells ties apart by their text is read in every order too.
- `allocationStates` and `summaryStates` both exercise `splitAndPayment`. An amount correction precedes a balanced two-line allocation with distinct destinations, then a payment-only correction follows it.
- `summaryHistories` mixes the original `linelessHistories` with `appliedHistories` carrying optional allocations. The summary law has one fixed history: the 101-to-99-cent change followed by a 38/61-cent allocation. Its constructions retain `splitAndPayment`, an empty history and a field explicitly restored to its original value. The fixed 40/61-cent split followed by a payment correction belongs to the allocation law, and the read-order law has two: an amount-then-fund pair read in both orders, which the unrepaired fold also passes, and two amounts recorded a microsecond apart in one millisecond, which it fails.

## Driver and check

Every driver calls the real fold with fresh records and records exceptions so that failure to return cannot count as agreement.

- `readEffectiveValues` records the effective scalars. `checkEffectiveValues` compares them with the per-field predictions. Calibrations substitute the last value delivered, ignore a null fund, reset an independently corrected missionary, lose a microsecond, and return an amount outside the tied suppliers’ set.
- `foldThenRereadRecords` retains the input objects and the exact array it hands to the fold. `checkStoredRecords` compares the full post-read contents of both with the model. Calibrations overwrite the original amount, strip lines from a supplied record and empty the handed list.
- `readInEveryRotation` folds a generated order, its reverse and every rotation of both, sorting a copy of each returned changed-field list. For three corrections that is every order. `checkOneTruth` compares every successful result with the first, including duplicate field names. Its calibrations make the returned line set, the amount at a two-way tie, or the amount at a three-way tie, written three ways or alike, depend on delivery order. The last returns the middle correction read, which a sequence and its reverse share.
- `readAllocations` folds each prefix, including the empty prefix. `checkAllocations` checks each predicted fallback or complete set. Its calibration restores staged allocations after the payment-only correction.
- `readSummary` records sorted names and the difference flag. With supplied lines it projects the scalar names, retaining duplicates. `checkSummary` compares those observations with the before/after prediction. When only the allocation might differ, either boolean flag is allowed. Calibrations list a restated field, report a difference for an empty history, and hide a changed amount behind an allocation label.

## Limits

- Histories cover finite, parseable instants and distinct adjustment IDs. The read-order law requires a consistent result for exact ties. The greater-ID choice matches the SQL receipt reader and is pinned in the fold’s example tests. Histories write instants at `Z` and at `+07:00` only. The example tests cover a negative offset and unreadable timestamps. Five ledger entries concern the fallback for an unreadable timestamp. Two concern comparisons between identical IDs. The UUID primary key excludes identical IDs from stored rows. The adjustment writer stamps each row from the database clock, so the rows it writes carry finite instants. The column itself also admits `infinity`, which arrives as text no instant parses from: the fold reads it as unreadable and sorts it first, where a row at `infinity` would be the latest. No such row is known, and one is outside these histories. A history longer than three corrections is read in twice its length of orders, not in all of them.
- The laws call the fold. Two callers choose which corrections reach it: the receipt decision for a keyed retry takes the corrections ordered before the retried one, and a rebuilt receipt takes those recorded by the instant it was requested. Both use the fold's order and precision through `orderContributionAdjustments` and `contributionAdjustmentRecordedBy`. Example tests in `tests/unit/packages/api/admin/contribution-adjustment-operations.test.ts` and `tests/unit/packages/api/giving-receipts-send.test.ts` hold those two callers, not a law.
- Exact value and allocation predictions use applied records. Reversed records are exercised for preservation and consistency between reads. Their financial effect is an open owner question.
- ADR-CD-004 directs posted corrections through exact per-line/source postings and forbids replacing a whole line array. It leaves open how the legacy fold should reconcile two or more supplied sets, including whole-array selection versus per-line merging. The allocation law covers an absent set and a single nonempty set. An explicitly empty array has no decided legacy clearing semantics.
- The fold receives no staged lines for comparing before and after. The accepted text leaves open how to label a line-only change and what material-difference flag to report for it. The gap ledger records the two mutations that omit the designation label. The presentation order of changed-field names is also unspecified.
- The boundary is the in-memory fold. Database row loading and ordering, `mapContributionAdjustmentRow`, the detail projection, posting SQL, refund admission and donor identity changes have their own seams.
