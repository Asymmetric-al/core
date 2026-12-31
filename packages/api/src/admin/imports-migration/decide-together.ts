import type { AccessSubject } from "./data-tools-access";
import type { ImportOwners } from "./import-owners";
import type { Saved } from "./import-records";
import { DECIDED_TOGETHER } from "./plan-groups";
import type { RowChoice } from "./plan-groups";
import { reviewPages, seesMatch, seesPeers } from "./record-sight";
import type { createReviewRecords, ReviewRow } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

type Review = Pick<
  ReturnType<typeof createReviewRecords>,
  "decideTogether" | "readRows"
>;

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
  let first: ReviewRow | undefined;
  let count = 0;

  for await (const page of reviewPages(review, owners, viewer, {
    importId,
    planRevision,
    reason: DECIDED_TOGETHER,
    afterRow: 0,
  })) {
    if (page.outcome === "refused") {
      return page;
    }

    const isOpen = page.rows.every(
      (row) => seesMatch(row, page.sights) && seesPeers(row, page.sights),
    );

    if (!isOpen) {
      return refuse("changed_elsewhere");
    }

    first ??= page.rows[0];
    count += page.rows.length;
  }

  if (first === undefined || choice === "add_as_new") {
    return refuse("changed_elsewhere");
  }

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
