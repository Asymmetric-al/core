"use client";

import { supportCadenceSchema } from "@asym/api/field-accounts/cycles/answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useState } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { RadioQuestion } from "../../_lib/radio-question";
import { ProblemSummary } from "../problem-summary";
import { useSavingOnce } from "../saving";
import { CADENCES } from "./cycle-words";
import { SUPPORT_CYCLES_QUERY_KEY, chooseCadence } from "./cycles-api";

import type {
  SupportCadence,
  SupportCyclesAnswer,
  supportCadenceChosenSchema,
} from "@asym/api/field-accounts/cycles/answer";
import type { CadenceChoice as Choice } from "./cycles-api";
import type { z } from "zod";

const OPTIONS = [
  { value: "monthly", title: "Every month" },
  { value: "biweekly", title: "Every two weeks" },
] as const;

const savedWords = (cadence: SupportCadence) =>
  `Saved. Cycles that begin from now on end ${CADENCES[cadence]}.`;

export function CadenceChoice({
  current: { cadence, version, canChoose },
  mayChange,
  onSaved,
}: {
  current: SupportCyclesAnswer["cadence"];
  mayChange: boolean;
  onSaved: (words: string) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<Choice | null>(null);
  const isCurrent = choice?.expectedVersion === version;
  const chosen = isCurrent ? choice.cadence : cadence;

  const { error, isPending, reset, send } = useSavingOnce<
    Choice,
    z.infer<typeof supportCadenceChosenSchema>
  >(chooseCadence, SUPPORT_CYCLES_QUERY_KEY);

  const isSavedAfterAll =
    isUnknownOutcome(error) && !isCurrent && choice?.cadence === cadence;

  useEffect(() => {
    if (isSavedAfterAll) {
      reset();
      onSaved(savedWords(cadence));
    }
  }, [cadence, isSavedAfterAll, onSaved, reset]);

  const save = (change: Choice) =>
    send(change, {
      onSaved: () => {
        setChoice(null);
        onSaved(savedWords(change.cadence));
      },
      onRefused: () => setChoice(null),
    });

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex w-full min-w-0 flex-col items-start gap-3"
    >
      <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">
        How often a cycle ends
      </h2>
      {canChoose ? (
        <>
          <ProblemSummary failure={isSavedAfterAll ? null : error} />
          <RadioQuestion
            id={id}
            question="When should a cycle end?"
            description="This is for cycles that begin from now on. The open cycle keeps its last day, and the assessment stays monthly."
            options={OPTIONS}
            value={chosen}
            onChange={(value) =>
              setChoice({
                cadence: supportCadenceSchema.parse(value),
                expectedVersion: version,
              })
            }
            problem={undefined}
          />
          {choice && chosen !== cadence && mayChange ? (
            <Button
              size="sm"
              disabled={isPending}
              focusableWhenDisabled
              onClick={() => save(choice)}
            >
              {isPending ? "Saving…" : "Save"}
            </Button>
          ) : null}
        </>
      ) : (
        <p className="max-w-prose text-sm">
          A cycle ends {CADENCES[cadence]}. Only somebody who can see every
          legal entity of your organization can change this.
        </p>
      )}
    </section>
  );
}
