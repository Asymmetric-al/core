import type { AccessSubject } from "./data-tools-access";
import type { ImportOwners } from "./import-owners";
import type { Saved } from "./import-records";
import { DECIDED_TOGETHER } from "./plan-groups";
import type { RowChoice } from "./plan-groups";
import { readGroupSight } from "./record-sight";
import type { GroupSight } from "./record-sight";
import { isDecidedTogether, rowsOf } from "./review-records";
import type { createReviewRecords } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

type Review = Pick<
  ReturnType<typeof createReviewRecords>,
  "decideTogether" | "readRecords" | "readRows"
>;

export const TOGETHER_GROUPS = [
  "needs_decision",
  "fill_in",
  "left_out",
] as const;

type TogetherGroup = (typeof TOGETHER_GROUPS)[number];

export type TogetherSight = Pick<
  GroupSight,
  "outcome" | "unlisted" | "visible"
>;

const NOBODY: TogetherSight = { outcome: "found", unlisted: [], visible: [] };

const togetherIn = ({ unlisted, visible }: TogetherSight): TogetherSight => ({
  outcome: "found",
  unlisted: unlisted.filter(isDecidedTogether),
  visible: visible.filter(isDecidedTogether),
});

function restIn(
  group: TogetherGroup,
  { unlisted, visible }: TogetherSight,
): TogetherGroup | undefined {
  if (group === "fill_in") {
    return "needs_decision";
  }

  return [...unlisted, ...visible].some(({ address_open: isOpen }) => isOpen)
    ? "fill_in"
    : undefined;
}

export async function readTogether(
  readSight: (group: TogetherGroup) => Promise<Refused | TogetherSight>,
  groups: readonly TogetherGroup[],
): Promise<Refused | TogetherSight> {
  for (const group of groups) {
    const sight = await readSight(group);

    if (sight.outcome === "refused") {
      return sight;
    }

    const found = togetherIn(sight);

    if (found.unlisted.length + found.visible.length > 0) {
      const other = restIn(group, found);
      const rest = other === undefined ? NOBODY : await readSight(other);

      if (rest.outcome === "refused") {
        return rest;
      }

      const { unlisted, visible } = togetherIn(rest);

      return {
        outcome: "found",
        unlisted: [...found.unlisted, ...unlisted],
        visible: [...found.visible, ...visible],
      };
    }
  }

  return NOBODY;
}

interface GroupDecision {
  readonly operationId: string;
  readonly importId: string;
  readonly planRevision: number;
  readonly seenRevision: number;
  readonly choice: RowChoice;
}

interface DecidedGroup extends Saved {
  readonly decided: number;
  readonly others: number;
  readonly notPossible: number;
}

export async function decideTogether(
  review: Review,
  owners: Pick<ImportOwners, "sightOf">,
  viewer: AccessSubject,
  { seenRevision, ...decision }: GroupDecision,
  unchanged: Saved,
): Promise<DecidedGroup | Refused> {
  const { importId, planRevision, choice } = decision;
  const groups = unchanged.import.plan?.groups;

  const together = await readTogether(
    async (group) =>
      groups?.[group] === 0
        ? NOBODY
        : await readGroupSight(review, owners, viewer, {
            importId,
            planRevision,
            group,
          }),
    TOGETHER_GROUPS,
  );

  if (together.outcome === "refused") {
    return together;
  }

  const page = await review.readRows({
    importId,
    planRevision,
    reason: DECIDED_TOGETHER,
    afterRow: 0,
    limit: 1,
  });

  if (page.outcome === "refused") {
    return page;
  }

  const [first] = page.rows;

  if (
    first === undefined ||
    together.unlisted.length > 0 ||
    choice === "add_as_new"
  ) {
    return refuse("changed_elsewhere");
  }

  const count = rowsOf(together.visible);

  if (first.decision_id !== null && first.decision_id > seenRevision) {
    const isOwn = first.decided_by_viewer === true;

    return {
      ...unchanged,
      decided: isOwn && first.decision === choice ? count : 0,
      others: isOwn ? 0 : count,
      notPossible: 0,
    };
  }

  const saved = await review.decideTogether({
    ...decision,
    count,
    seenDecision: first.decision_id,
  });

  return saved.outcome === "refused"
    ? saved
    : { ...saved, others: 0, notPossible: 0 };
}
