import type {
  FieldChange,
  MatchAnswer,
  MatchReason,
  RecordVersion,
  ValidationAnswer,
} from "./import-owners";

export const REVIEW_GROUPS = [
  "needs_fixing",
  "needs_decision",
  "new",
  "fill_in",
  "no_change",
  "kept",
  "left_out",
  "held",
] as const;

export type ReviewGroup = (typeof REVIEW_GROUPS)[number];

export const ROW_CHOICES = ["add_as_new", "use_match", "leave_out"] as const;

export type RowChoice = (typeof ROW_CHOICES)[number];

export const DECIDED_TOGETHER = "archived_by_import";

export const TOGETHER_CHOICES = ["use_match", "leave_out"] as const;

type MatchGroup = Extract<ReviewGroup, "fill_in" | "no_change" | "kept">;

interface MatchedRecord {
  readonly record: RecordVersion;
  readonly matchPlanned: MatchGroup;
  readonly changes: readonly FieldChange[];
}

type WriteChoice = Exclude<RowChoice, "leave_out">;

interface RefusedChoice {
  readonly choice: WriteChoice;
  readonly fields: readonly string[];
}

export type GroupedRow =
  | { readonly planned: "needs_fixing"; readonly fields: readonly string[] }
  | { readonly planned: "held"; readonly heldFor: RecordVersion }
  | { readonly planned: "left_out" | "new" }
  | {
      readonly planned: "needs_decision";
      readonly reason: MatchReason;
      readonly record: RecordVersion | undefined;
      readonly fitted: readonly string[];
      readonly options?: readonly MatchedRecord[];
      readonly matched: MatchedRecord | undefined;
      readonly refused: RefusedChoice | undefined;
      readonly leftOut: readonly string[] | undefined;
    }
  | {
      readonly planned: MatchGroup;
      readonly by: "source_id" | "owner_rule";
      readonly matched: MatchedRecord;
    };

export function matchedGroup(changes: readonly FieldChange[]): MatchGroup {
  if (changes.some((change) => change.kept && !change.alreadyRestricted)) {
    return "kept";
  }

  return changes.some(({ kept }) => !kept) ? "fill_in" : "no_change";
}

export const recordOf = (match: MatchAnswer): RecordVersion | undefined =>
  "record" in match ? match.record : undefined;

export const fittedBy = (match: MatchAnswer): readonly RecordVersion[] => {
  const first = recordOf(match);
  const others = match.match === "uncertain" ? (match.fitted ?? []) : [];

  return [
    ...new Map(
      [...(first === undefined ? [] : [first]), ...others].map(
        (record) => [record.id, record] as const,
      ),
    ).values(),
  ];
};

export const isWrittenAsNew = ({ match }: MatchAnswer): boolean =>
  match === "none" || match === "uncertain";

export const hasBoundId = (match: MatchAnswer): boolean =>
  match.match === "uncertain" && match.by === "source_id";

const refusedChoiceOf = (
  asNew: ValidationAnswer | undefined,
  asMatch: ValidationAnswer | undefined,
): RefusedChoice | undefined => {
  if (asNew?.outcome === "refused") {
    return { choice: "add_as_new", fields: asNew.fields };
  }

  return asMatch?.outcome === "refused"
    ? { choice: "use_match", fields: asMatch.fields }
    : undefined;
};

export function decidedByPerson(
  group: GroupedRow,
  reason: MatchReason,
): GroupedRow {
  if (group.planned === "new") {
    return {
      planned: "needs_decision",
      reason,
      record: undefined,
      fitted: [],
      matched: undefined,
      refused: undefined,
      leftOut: undefined,
    };
  }

  return "by" in group
    ? {
        planned: "needs_decision",
        reason,
        record: group.matched.record,
        fitted: [group.matched.record.id],
        matched: group.matched,
        refused: { choice: "add_as_new", fields: [] },
        leftOut: undefined,
      }
    : group;
}

export function groupRow(
  match: MatchAnswer,
  {
    asNew,
    asMatch,
  }: {
    readonly asNew: ValidationAnswer | undefined;
    readonly asMatch: ValidationAnswer | undefined;
  },
): GroupedRow {
  if (match.match === "left_out") {
    return { planned: "left_out" };
  }

  const refused = [asNew, asMatch].flatMap((answer) =>
    answer?.outcome === "refused" ? [answer.fields] : [],
  );

  const record = recordOf(match);

  const possible =
    (isWrittenAsNew(match) ? 1 : 0) + (record === undefined ? 0 : 1);

  if (refused.length === possible) {
    return { planned: "needs_fixing", fields: [...new Set(refused.flat())] };
  }

  if (match.match === "none") {
    return { planned: "new" };
  }

  const matched =
    record === undefined || asMatch?.outcome !== "accepted"
      ? undefined
      : {
          record,
          changes: asMatch.changes,
          matchPlanned: matchedGroup(asMatch.changes),
        };

  if (match.match === "uncertain") {
    return {
      planned: "needs_decision",
      reason: match.reason,
      record,
      fitted: fittedBy(match).map(({ id }) => id),
      matched,
      refused: refusedChoiceOf(asNew, asMatch),
      leftOut: asNew?.outcome === "accepted" ? asNew.leftOut : undefined,
    };
  }

  if (matched === undefined) {
    throw new Error("unexpected_failure");
  }

  return match.match === "archived"
    ? {
        planned: "needs_decision",
        reason: DECIDED_TOGETHER,
        record: matched.record,
        fitted: [matched.record.id],
        matched: { ...matched, matchPlanned: "fill_in" },
        refused: { choice: "add_as_new", fields: [] },
        leftOut: undefined,
      }
    : { planned: matched.matchPlanned, by: match.by, matched };
}
