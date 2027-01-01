"use client";

import { COST_RELEASE_BLOCKED } from "@asym/api/admin/accounting/cost-releases-answer";
import type {
  CostDecision,
  CostReview,
  CostTreatment,
} from "@asym/api/admin/accounting/cost-releases-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import { ChoiceField } from "./choice-field";
import {
  COST_TREATMENT_WORDS,
  costChanges,
  costGroups,
  costLineInWords,
  costsCounted,
  costsIn,
  costsInWords,
  decisionInWords,
  revisedInWords,
  unreadGroups,
} from "./cost-words";
import { Day, useMonthName } from "./moment";
import { RecordedLines } from "./release-lines";
import { ReviewSteps, isSettling } from "./review-steps";

import type { CostGroup } from "./cost-words";
import type { CostReleaseAsked } from "./releases-api";
import type { Sending } from "./use-change";

const LATER = "later";

const isTreatment = (value: string): value is CostTreatment =>
  Object.hasOwn(COST_TREATMENT_WORDS, value);

function MonthChoice({
  decision: { treatments, firstOpenMonth },
  chosen,
  disabled,
  onChoose,
}: {
  decision: CostDecision;
  chosen: CostTreatment | null;
  disabled: boolean;
  onChoose: (treatment: CostTreatment | null) => void;
}) {
  const id = useId();
  const month = useMonthName();

  return (
    <fieldset disabled={disabled} className="sm:max-w-md">
      <ChoiceField
        id={`${id}-month`}
        label="Where do these fees go in your books?"
        choices={[
          { value: LATER, label: "Not chosen yet" },
          ...treatments.map((value) => ({
            value,
            label: COST_TREATMENT_WORDS[value](
              firstOpenMonth && month(firstOpenMonth),
            ),
          })),
        ]}
        value={chosen ?? LATER}
        onChange={(value) => onChoose(isTreatment(value) ? value : null)}
      />
    </fieldset>
  );
}

function WhereTheyGo({ review }: { review: CostReview }) {
  const { decision, monthStart, periodStart } = review;

  if (decision?.state !== "ready" || costsIn(review).length === 0) {
    return null;
  }

  return (
    <p className="text-sm text-muted-foreground">
      {decision.treatment === "first_open_month" && periodStart ? (
        <>
          They go into your books on <Day on={periodStart} />, the first day of
          the first open month.
        </>
      ) : (
        `Each fee goes into your books on its own day${monthStart === periodStart ? "" : ", in its own month"}.`
      )}
    </p>
  );
}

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
  chosen,
  disabled,
  onChoose,
}: {
  review: CostReview;
  chosen: CostTreatment | null;
  disabled: boolean;
  onChoose: (treatment: CostTreatment | null) => void;
}) {
  const { decision, mayChoose, costs } = review;
  const words = decision && decisionInWords(decision, mayChoose);
  const asks = decision?.state === "choose" || chosen !== null;

  return (
    <>
      {words ? (
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>{words.title}</AlertTitle>
          <AlertDescription>{words.who}</AlertDescription>
        </Alert>
      ) : null}
      {decision && asks && mayChoose && decision.treatments.length > 0 ? (
        <MonthChoice
          decision={decision}
          chosen={chosen}
          disabled={disabled}
          onChoose={onChoose}
        />
      ) : null}
      <WhereTheyGo review={review} />
      <CostGroups label="Fees not released yet" groups={costGroups(costs)} />
      <CostGroups label="Fees that wait" groups={unreadGroups(costs)} />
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
}: {
  review: CostReview;
  checking: boolean;
  chosen: CostTreatment | null;
  onChoose: (treatment: CostTreatment | null) => void;
  onCheck: (review: CostReview) => void;
  sending: Sending<CostReleaseAsked>;
  onStartOver: () => void;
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
