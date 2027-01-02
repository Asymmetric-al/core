import { reviewedChanges, validReplacements } from "./people-import-job";
import type { ReviewWork, ReviewResult } from "./held-review-records";
import type { ImportChunkRows } from "./import-job-records";
import type { PeopleField, SharedAddress } from "./import-owners";
import { matchedGroup } from "./plan-groups";
import { restrictionsOf, sourceFieldsOf } from "./row-writes";
import type { MatchedRow } from "./row-writer";

export type ReviewPlan =
  | { result: ReviewResult }
  | { chunk: ImportChunkRows; row: MatchedRow };

export function confirmedAddress(
  { row, use, review_email_match: match }: ReviewWork,
  proof: SharedAddress | undefined,
) {
  const changesEmail = row.changes.some(
    ({ field, kept }) =>
      !kept &&
      use.fields.some(({ key, kind }) => key === field && kind === "email"),
  );

  if (!changesEmail || !match || !match.ids.length) {
    return proof === undefined;
  }

  const holder = proof?.holder.recordId;

  return (
    !!proof &&
    !!holder &&
    match.ids.includes(holder) &&
    !proof.keeps &&
    holder !== row.record_id
  );
}

export function reviewPlan(
  review: ReviewWork,
  fields: readonly PeopleField[],
): ReviewPlan | undefined {
  const { row, use } = review;
  const effects = row.effects.filter(({ value }) => value.trim() !== "");
  const keys = new Set(effects.map(({ field }) => field));

  const actual = row.changes.flatMap((change) =>
    !change.kept && change.replaces ? [change.field] : [],
  );

  const replaces = actual.length > 0;
  const allowed = new Set(use.replace);
  const restrictions = restrictionsOf(use, effects);
  const sources = sourceFieldsOf(use, effects);

  if (
    (use.clear?.length ?? 0) > 0 ||
    row.withheld_changes.length ||
    row.withheld_replacements.length ||
    review.replaces !== replaces ||
    actual.some((key) => !allowed.has(key)) ||
    row.changes.some(
      (change) => !keys.has(change.field) || (!change.kept && change.clears),
    ) ||
    restrictions.some(
      (field) =>
        !row.changes.some(
          (change) =>
            change.field === field &&
            (!change.kept || change.alreadyRestricted),
        ),
    ) ||
    sources.length > 1 ||
    (sources.length === 1) !== (review.source_id !== null) ||
    row.has_source_id !== (review.source_id !== null) ||
    (review.source_id !== null &&
      (!review.namespace ||
        effects.find(({ field }) => field === sources[0])?.value.trim() !==
          review.source_id))
  ) {
    return undefined;
  }

  for (const key of keys) {
    const field = fields.find((entry) => entry.key === key);
    const planned = use.fields.find((entry) => entry.key === key);

    if (
      !field ||
      field.kind !== planned?.kind ||
      field.partOf !== planned.partOf ||
      review.left_out_fields.includes(key)
    ) {
      return undefined;
    }
  }

  const planned = matchedGroup(row.changes);

  if (planned === "no_change") {
    return {
      result: {
        row: row.ordinal,
        matched: planned,
        changed: false,
        effects: [],
      },
    };
  }

  if (planned === "kept" && row.changes.every(({ kept }) => kept)) {
    return {
      result: {
        row: row.ordinal,
        matched: planned,
        savedWithKept: false,
        changed: false,
        effects: [],
      },
    };
  }

  const matched = { ...row, effects, planned };

  const chunk: ImportChunkRows = {
    outcome: "found",
    tenant_id: review.tenant_id,
    row_count: 1,
    is_replay: review.was_handed_out,
    is_filing: false,
    is_stopping: false,
    plan_revision: review.plan_revision,
    confirmed_on: review.confirmed_on,
    use: { ...use, replace: actual },
    clears_confirmed: {},
    left_out_fields: review.left_out_fields,
    required_fields: review.required_fields,
    lost_fields: [],
    omitted: [],
    rows: [matched],
  };

  const changes = reviewedChanges(chunk);

  return changes && validReplacements(chunk.use, fields, changes.chosen)
    ? { chunk, row: matched }
    : undefined;
}
