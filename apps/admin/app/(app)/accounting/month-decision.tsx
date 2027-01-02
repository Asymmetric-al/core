"use client";

import type {
  EvidenceReview,
  MonthDecision,
  MonthTreatment,
} from "@asym/api/admin/accounting/evidence-review-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useId } from "react";

import { ChoiceField } from "./choice-field";
import { TREATMENT_WORDS, decisionInWords } from "./evidence-words";
import { Day, useMonthName } from "./moment";

import type { EvidenceNames } from "./evidence-words";
import type { LeftOutWords } from "./release-words";

const LATER = "later";

const isTreatment = (value: string): value is MonthTreatment =>
  Object.hasOwn(TREATMENT_WORDS, value);

export interface MonthChoosing {
  chosen: MonthTreatment | null;
  disabled: boolean;
  onChoose: (treatment: MonthTreatment | null) => void;
}

export function MonthChoice({
  label,
  words = TREATMENT_WORDS,
  decision: { treatments, firstOpenMonth },
  chosen,
  disabled,
  onChoose,
}: MonthChoosing & {
  label: string;
  words?: typeof TREATMENT_WORDS;
  decision: Pick<MonthDecision<string>, "treatments" | "firstOpenMonth">;
}) {
  const id = useId();
  const month = useMonthName();

  return (
    <fieldset disabled={disabled} className="sm:max-w-md">
      <ChoiceField
        id={`${id}-month`}
        label={label}
        choices={[
          { value: LATER, label: "Not chosen yet" },
          ...treatments.map((value) => ({
            value,
            label: words[value](firstOpenMonth && month(firstOpenMonth)),
          })),
        ]}
        value={chosen ?? LATER}
        onChange={(value) => onChoose(isTreatment(value) ? value : null)}
      />
    </fieldset>
  );
}

type DecidedMonth<Reason extends string> = Pick<
  EvidenceReview,
  "mayChoose" | "monthStart" | "periodStart"
> & { decision: MonthDecision<Reason> | null };

function WhereTheyGo({
  names,
  review: { decision, monthStart, periodStart },
}: {
  names: EvidenceNames;
  review: DecidedMonth<string>;
}) {
  return (
    <p className="text-sm text-muted-foreground">
      {decision?.treatment === "first_open_month" && periodStart ? (
        <>
          They go into your books on <Day on={periodStart} />, the first day of
          the first open month.
        </>
      ) : (
        `Each ${names.one} goes into your books on its own day${monthStart === periodStart ? "" : ", in its own month"}.`
      )}
    </p>
  );
}

export function MonthDecided<Reason extends string>({
  names,
  words,
  review,
  anyIncluded,
  ...choosing
}: MonthChoosing & {
  names: EvidenceNames;
  words: Record<Reason, LeftOutWords>;
  review: DecidedMonth<Reason>;
  anyIncluded: boolean;
}) {
  const { decision, mayChoose } = review;

  if (decision === null) {
    return null;
  }

  const says = decisionInWords(decision, mayChoose, words, names);
  const asks = decision.state === "choose" || choosing.chosen !== null;

  return (
    <>
      {says ? (
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>{says.title}</AlertTitle>
          <AlertDescription>{says.who}</AlertDescription>
        </Alert>
      ) : null}
      {asks && mayChoose && decision.treatments.length > 0 ? (
        <MonthChoice
          label={`Where do these ${names.many} go in your books?`}
          decision={decision}
          {...choosing}
        />
      ) : null}
      {decision.state === "ready" && anyIncluded ? (
        <WhereTheyGo names={names} review={review} />
      ) : null}
    </>
  );
}
