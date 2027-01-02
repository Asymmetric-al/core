"use client";

import { COST_RELEASE_BLOCKED } from "@asym/api/admin/accounting/cost-releases-answer";
import type { CostReview } from "@asym/api/admin/accounting/cost-releases-answer";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import {
  COSTS,
  LATE_COST_WORDS,
  costChanges,
  costGroups,
  costLineInWords,
  costsCounted,
  costsIn,
  costsInWords,
  revisedInWords,
  waitingGroups,
} from "./cost-words";
import { Day, useDayName } from "./moment";
import { MonthDecided } from "./month-decision";
import { RecordedLines } from "./release-lines";
import { ReviewSteps, isSettling } from "./review-steps";

import type { CostGroup } from "./cost-words";
import type { EvidenceStep } from "./evidence-releases";
import type { MonthChoosing } from "./month-decision";
import type { CostReleaseAsked } from "./releases-api";
import type { Sending } from "./use-change";

function Revised(given: Parameters<typeof revisedInWords>[0]) {
  const words = revisedInWords(given);

  return words ? (
    <span className="block text-muted-foreground">{words}</span>
  ) : null;
}

function CostGroups({
  label,
  groups,
}: {
  label: string;
  groups: readonly CostGroup[];
}) {
  return groups.length === 0 ? null : (
    <ul aria-label={label} className="flex flex-col divide-y divide-border">
      {groups.map(({ key, title, who, sum, costs }) => (
        <li key={key} className="flex flex-col gap-1 py-3 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <p className="font-medium">{title}</p>
            {sum === null ? null : <p className="tabular-nums">{sum}</p>}
          </div>
          {who ? <p className="text-muted-foreground">{who}</p> : null}
          <details>
            <summary className="cursor-pointer text-muted-foreground">
              {costsCounted(costs.length)}
              <span className="sr-only">: {title}</span>
            </summary>
            <ul className="flex flex-col gap-1 pt-2 pl-4">
              {costs.map((cost) => (
                <li key={cost.costId} className="tabular-nums">
                  <Day on={cost.happenedOn} />
                  {cost.amount === null ? null : `, ${inDollars(cost.amount)}`}
                  {cost.whole === null ? null : (
                    <Revised
                      bookedBefore={cost.bookedBefore}
                      whole={cost.whole}
                    />
                  )}
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}

function Happened({
  review,
  ...choosing
}: MonthChoosing & { review: CostReview }) {
  const dayName = useDayName();

  return (
    <>
      <MonthDecided
        {...choosing}
        names={COSTS}
        words={LATE_COST_WORDS}
        review={review}
        anyIncluded={costsIn(review).length > 0}
      />
      <CostGroups
        label="Fees not released yet"
        groups={costGroups(review.costs)}
      />
      <CostGroups
        label="Fees that wait"
        groups={waitingGroups(review.costs, dayName)}
      />
    </>
  );
}

function Recorded({ review }: { review: CostReview }) {
  const { policyVersion, correctionVersion, recorded } = review;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Each fee becomes one entry in your books. No gift changes: your books
        keep showing the full amount the donor gave.
      </p>
      <RecordedLines
        lines={recorded}
        gifts={[]}
        currency="usd"
        wordsOf={costLineInWords}
      />
      <p className="text-sm text-muted-foreground">
        By version {policyVersion} of your rules for gifts
        {correctionVersion === null
          ? null
          : ` and version ${correctionVersion} of your rules under “When something changes later”`}
        .
      </p>
    </>
  );
}

const WORDS = {
  what: "fees",
  posts:
    "It posts these fees to your books, one entry for each, with the accounts and the fund you see here.",
};

function includedWords(review: CostReview) {
  const included = costsIn(review);

  return included.length === 0 ? null : costsInWords(included);
}

export function CostReviewSteps({
  review,
  chosen,
  onChoose,
  ...steps
}: EvidenceStep & {
  review: CostReview;
  sending: Sending<CostReleaseAsked>;
  children?: ReactNode;
}) {
  return (
    <ReviewSteps<CostReview, CostReleaseAsked>
      {...steps}
      review={review}
      anything={review.costs.length > 0}
      included={includedWords}
      words={WORDS}
      checkedOf={() =>
        chosen === null
          ? "What did you check?"
          : "What did you check, and why do they go into this month?"
      }
      blocked={COST_RELEASE_BLOCKED}
      counted={costsCounted}
      changesOf={costChanges}
      happened={
        <Happened
          review={review}
          chosen={chosen}
          disabled={isSettling(steps.sending)}
          onChoose={onChoose}
        />
      }
      recorded={Recorded}
      askedOf={(shown, reviewed) => ({
        ...reviewed,
        costIds: costsIn(shown).map(({ costId }) => costId),
        treatment: shown.decision?.treatment ?? null,
      })}
    />
  );
}
