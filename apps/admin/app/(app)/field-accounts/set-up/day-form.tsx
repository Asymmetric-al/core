"use client";

import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { ProblemSummary } from "../problem-summary";
import { FIRST_POSSIBLE_DAY, dayProblem } from "./opening-words";

import type { Preparing } from "./use-preparing";

const NOT_REVIEWED = {
  refused: "This can’t be reviewed yet",
  unknown: "This can’t be reviewed yet",
};

export function DayForm({
  today,
  timeZone,
  preparing: {
    day,
    changeDay,
    startReview,
    isReviewing,
    isSaving,
    answer,
    prepared,
  },
}: {
  today: string;
  timeZone: string;
  preparing: Preparing;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const dayField = useRef<HTMLInputElement>(null);
  const [checked, setChecked] = useState(false);
  const found = dayProblem(day, today);
  const problem = checked ? found : undefined;
  const label = prepared || answer ? "Review again" : "Review";

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (isReviewing || isSaving) {
      return;
    }

    setChecked(found !== undefined);

    if (found === undefined) {
      startReview(day);
    } else {
      requestAnimationFrame(() => summary.current?.focus());
    }
  };

  return (
    <form
      noValidate
      aria-label="Review an opening"
      onSubmit={submit}
      className="flex max-w-prose flex-col items-start gap-4"
    >
      <ProblemSummary
        ref={summary}
        problems={problem ? [{ field: id, text: problem }] : []}
        failure={null}
        titles={NOT_REVIEWED}
        onChoose={() => dayField.current?.focus()}
      />
      <LabeledField
        label="First day"
        description={`Field Accounts begin at zero when this day begins in the time zone ${timeZone}. From then on, everything about this support has to be in Asym.`}
        error={problem}
        className="w-full"
      >
        <Input
          ref={dayField}
          type="date"
          min={FIRST_POSSIBLE_DAY}
          max={today}
          readOnly={isSaving}
          value={day}
          onChange={(event) => {
            setChecked(false);
            changeDay(event.target.value);
          }}
        />
      </LabeledField>
      <Button
        type="submit"
        variant={answer ? "outline" : "default"}
        disabled={isReviewing || isSaving}
        focusableWhenDisabled
      >
        {isReviewing ? "Reviewing…" : label}
      </Button>
    </form>
  );
}
