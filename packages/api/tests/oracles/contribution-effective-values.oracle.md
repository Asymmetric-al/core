# Contribution effective values

## What this oracle owns

The promise that a gift's effective values are one fold of its original values
and its corrections: the latest correction of each field is in effect, the
original and the correction records are never rewritten, and the result does
not depend on the order the corrections were read in. It owns
`deriveEffectiveContribution` in
`src/admin/contribution-shared/effective-values.ts`, the fold used for gifts
not yet on postings.

## The contract at a glance

```ts
deriveEffectiveContribution({
  original,
  adjustments: [laterAmount, earlierAmount],
});
// → effective.amountCents is laterAmount's value, whatever the order supplied
// → original and every adjustment record are unchanged
// → the same whole result for [earlierAmount, laterAmount]
// → changedFields lists exactly the fields whose effective value differs from original
deriveEffectiveContribution({ original, adjustments: [{ fundId: null }] }); // → effective.fundId is null: a cleared fund is a correction
```

## Where it is easy to get wrong

Why can a gift show two amounts? Readers hand the fold their rows in different
orders, and the fold sorts by creation time. A fold that applies corrections in
the order it receives them, or keeps the first value it meets, gives each
surface its own answer. The second trap is "not set": a correction that clears
the fund carries `null`, and a correction of zero cents carries `0`; a fold
that tests truthiness drops both. The third is a later correction that touches
another field: it must leave the earlier correction of this field in effect,
not reset it to the original.

## Laws

- `contribution.effective.latest-correction-wins`: each scalar field in effect
  is the value of the latest-created applied correction that sets it, or the
  original value when none does, whatever order the corrections are supplied
  in. ADR-CD-004 makes corrections an append-only ledger with one effective
  fold, and the contribution-operations requirement says every read model
  derives from the same corrected truth.
- `contribution.effective.original-unchanged`: the fold leaves the original
  values and every correction record, applied or reversed, as they were.
  ADR-CD-004: "Never patch settled money"; the requirement: a correction is
  recorded "rather than silently overwriting money or allocation truth".
- `contribution.effective.read-order-independent`: the whole result, designation
  lines and summary included, is the same in either read order. ADR-CD-004:
  "CRM, Hub, detail and reporting consume the same effective fold"; the entry
  points requirement: the two surfaces "MUST show the same canonical gift
  truth".
- `contribution.effective.changed-fields-match`: the changed-field summary
  lists exactly the scalar fields whose effective value differs from the
  original, and reports a difference exactly when it lists one. ADR-CD-004
  exposes "original versus effective values"; the requirement keeps the
  original "explainable through before/after summary".

When a law breaks, a staff surface, a donor surface and a report show different
money or designation for one gift, or the record of what the donor first gave
is lost.

## Model

No expected value comes from sorting the corrections and folding them as
production does.

- `planReads` gives each correction an id from its generated position and a
  read order from its generated read key, so the order supplied to the fold is
  independent of creation time.
- `owedEffective` derives each field directly: `latestValue` scans the
  corrections once in generated order and keeps the value whose creation time
  is the largest among those that set the field, else the original value. It
  is a maximum per field, not a sorted replay.
- `owedStoredRecords` rebuilds the original values and every correction record
  from the plan, which is what must still be there after the fold.
- `owedOneTruth` states the relation: one result in every read order. The
  check compares the two reads with each other.
- `owedSummary` lists the scalar fields where `owedEffective` differs from the
  original, and owes a difference exactly when the list is not empty.

Creation times are built as text with microseconds (`instantText`), all whole
milliseconds in these histories.

## Histories

- `appliedHistories`, `mixedHistories` and `linelessHistories` draw a gift and
  up to six corrections with distinct creation times in whole milliseconds
  over ten days; each correction sets each field or leaves it alone, may set a
  fund or missionary to `null`, and may carry one to three designation lines.
  `appliedHistories` (latest correction) has applied corrections only,
  `mixedHistories` (original kept, read order) adds reversed ones, and
  `linelessHistories` (summary) has no lines.
- `foldStates` reports: no corrections; a later correction of a field read
  before an earlier one; a fund cleared to `null`; an amount corrected to
  zero; and a later correction that leaves an earlier corrected field alone.
  Each has a constructed history, so every run reaches it.
- `storedStates` reports an amount changed, lines carried and a reversed
  correction; `readOrderStates` reports two read orders, a reversed correction
  and two corrections with lines; `summaryStates` reports no corrections, a
  correction that restates the original value, and a changed field. Each
  required state has a constructed history.

## Driver and check

Every driver calls the real `deriveEffectiveContribution` with fresh objects
built from the plan and records either the result or the name of the error
thrown, so a crash is an observation the check rejects.

- `readEffectiveValues` folds in the plan's read order and records `effective`;
  `checkEffectiveValues` compares it with `owedEffective`.
- `foldThenRereadRecords` keeps the objects it passed in and records them after
  the fold; `checkStoredRecords` compares them with `owedStoredRecords`.
- `readInTwoOrders` folds in the read order and in its reverse and records both
  results; `checkOneTruth` requires the first to be a result and the second to
  equal it.
- `readSummary` records the sorted changed fields and the difference flag;
  `checkSummary` compares them with `owedSummary`.

Calibrations plant the wrong answers a tired implementer would give: the last
correction read wins, a `null` fund read as no correction, a later correction
that resets the fields it leaves alone, a corrected amount written into the
original, a correction stripped of its lines, lines that follow the read order,
a summary listing every touched field, and a difference reported with nothing
changed.

## Limits

- Creation times are distinct and at least one millisecond apart in every
  history. The fold compares creation times as `Date` values, which keep only
  milliseconds, and does not break equal instants by id; the receipt reader
  (`supabase/migrations/20261202020000_wp8b_2b_effective_view_and_readers.sql`)
  orders by creation time at full precision and then id. Two corrections less
  than a millisecond apart therefore fold by read order. That is a known
  finding; the unrestricted law lands with its repair in a later change.
- What a reversed correction contributes is not asserted: no accepted text says.
  Reversed corrections appear only where the law does not depend on it.
- Replacement designation lines are not asserted beyond read-order independence
  and being left unchanged. ADR-CD-004 rules out replacing a whole line array;
  this fold does that for gifts not yet on postings, and the posting model is
  SQL.
- Which rows each reader loads, and the order it loads them in, is outside this
  function. `mapContributionAdjustmentRow` is not owned.
- Open gaps are in `contribution-effective-values.oracle.gaps.json`: six
  changes to the designation-line path (which lines are in effect, and whether
  the summary lists them), all one owner question, because no accepted text
  says what this fold owes for lines.
