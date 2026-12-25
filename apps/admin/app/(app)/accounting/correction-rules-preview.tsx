"use client";

import { useId } from "react";

import { EXAMPLE_WORDS, outcomeInWords } from "./correction-rules-words";
import { Day, useDayName, useMonthName } from "./moment";

import type {
  CorrectionExample,
  CorrectionOutcome,
} from "@asym/api/admin/accounting/corrections-answer";

function Outcome({
  label,
  outcome,
}: {
  label: string;
  outcome: CorrectionOutcome;
}) {
  const names = { day: useDayName(), month: useMonthName() };

  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{outcomeInWords(outcome, names)}</dd>
    </div>
  );
}

export function CorrectionPreview({
  examples,
  proposed,
}: {
  examples: readonly CorrectionExample[];
  proposed: boolean;
}) {
  const headingId = useId();

  const withoutHardClose = !examples.some(
    ({ example }) => example === "refund_hard_closed",
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        Examples in your own months
      </h3>
      {examples.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Examples appear here once your books in Asym have started.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            None of these is a real gift or refund.
            {withoutHardClose ? " No month is hard closed yet." : null}
          </p>
          <ul aria-labelledby={headingId} className="flex flex-col gap-4">
            {examples.map((one) => (
              <li
                key={one.example}
                className="flex min-w-0 flex-col gap-1 text-sm"
              >
                <p className="font-medium wrap-anywhere">
                  {EXAMPLE_WORDS[one.example]}, dated{" "}
                  <Day on={one.happenedOn} />
                </p>
                <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
                  {one.active ? (
                    <Outcome label="With your rules" outcome={one.active} />
                  ) : null}
                  {proposed && one.proposed ? (
                    <Outcome
                      label="With the rules you’re confirming"
                      outcome={one.proposed}
                    />
                  ) : null}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
