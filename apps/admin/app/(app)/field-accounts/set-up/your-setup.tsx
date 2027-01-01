"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Day, Moment } from "../../_lib/moment";
import { ProblemSummary } from "../problem-summary";
import { ReadProblem } from "../read-problem";
import { DayForm } from "./day-form";
import { DISCARD_TITLES, DiscardOpening } from "./discard-opening";
import { OpeningCauses } from "./opening-causes";
import { ReviewedOpening } from "./opening-review";
import { CHANGED_AFTER, usePreparing } from "./use-preparing";

import type {
  LatestOpening,
  OpeningEntity,
  OpeningHolding,
} from "./set-up-api";
import type { Preparing, Say } from "./use-preparing";

function Facts({
  entity: { name, timeZone },
  holding: { currency, accounts },
}: {
  entity: OpeningEntity;
  holding: OpeningHolding;
}) {
  const facts = [
    ["Legal entity", name],
    ["Currency", currency.toUpperCase()],
    ["Field Accounts", String(accounts)],
    ["Time zone", timeZone ?? "Not chosen yet"],
  ] as const;

  return (
    <dl className="grid max-w-prose gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="mb-2 wrap-anywhere sm:col-span-3 sm:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function OpeningState({
  opening,
  timeZone,
}: {
  opening: LatestOpening;
  timeZone: string | null;
}) {
  if (opening === null) {
    return (
      <p>
        No opening is prepared yet. An opening says how each field account
        begins, and on which day.
      </p>
    );
  }

  if (opening.state === "withdrawn") {
    return (
      <p>
        No opening is prepared now. {opening.recordedBy} discarded the last one
        on <Moment at={opening.recordedAt} />.
      </p>
    );
  }

  return (
    <>
      <p>
        An opening is prepared: all Field Accounts begin at zero on{" "}
        <Day on={opening.throughDate} />. {opening.recordedBy} prepared it on{" "}
        <Moment at={opening.recordedAt} />.
      </p>
      {timeZone !== null && timeZone !== opening.timeZone ? (
        <p className="font-medium">
          {`The time zone has changed since, from ${opening.timeZone} to ${timeZone}. Review the opening again.`}
        </p>
      ) : null}
    </>
  );
}

function NoTimeZone() {
  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Something is needed first</AlertTitle>
      <AlertDescription>
        <p>
          This legal entity has no time zone yet. An administrator can choose
          one under Administration, Payment accounts.
        </p>
      </AlertDescription>
    </Alert>
  );
}

function Refused({ refusal, day, startReview }: Preparing) {
  return refusal?.of === "discard" ? (
    <ProblemSummary failure={refusal.failure} titles={DISCARD_TITLES} />
  ) : (
    <ProblemSummary failure={refusal?.failure ?? null}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => startReview(day, true)}
      >
        Review again
      </Button>
    </ProblemSummary>
  );
}

function Outcome({ preparing }: { preparing: Preparing }) {
  const { answer, reviewFailure, isOvertaken, isSaving, prepare } = preparing;

  if (reviewFailure) {
    return (
      <ReadProblem
        title="The review wasn’t finished"
        description={reviewFailure.message}
      />
    );
  }

  if (answer === undefined) {
    return null;
  }

  if (answer.outcome === "blocked") {
    return (
      <OpeningCauses
        causes={answer.causes}
        reviewedDay={preparing.reviewedDay}
        onUseDay={(day) => preparing.startReview(day, true)}
      />
    );
  }

  if (isOvertaken) {
    return (
      <ReadProblem
        warning
        title="Review it again"
        description="Somebody changed this opening meanwhile, so this review doesn’t count any more."
      />
    );
  }

  return (
    <>
      <ProblemSummary failure={preparing.unanswered}>
        <Button
          variant="outline"
          size="sm"
          disabled={isSaving}
          focusableWhenDisabled
          onClick={() => prepare(answer)}
        >
          Try again
        </Button>
      </ProblemSummary>
      <ReviewedOpening
        review={answer}
        currency={preparing.scope.currency}
        prepared={preparing.prepared}
        isSaving={isSaving}
        onPrepare={() => prepare(answer)}
      />
    </>
  );
}

export function YourSetup({
  entity,
  holding,
}: {
  entity: OpeningEntity;
  holding: OpeningHolding;
}) {
  const id = useId();
  const status = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState({ words: "", count: 0 });

  const say: Say = (words, takesFocus) => {
    setNotice(({ count }) => ({ words, count: count + 1 }));

    if (takesFocus) {
      requestAnimationFrame(() => status.current?.focus());
    }
  };

  const preparing = usePreparing(entity, holding, say);
  const { prepared, scope, startAnew, setRefusal, isSaving } = preparing;

  return (
    <section aria-labelledby={id} className="flex flex-col gap-6">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        Your setup
      </h2>
      <Facts entity={entity} holding={holding} />
      <div className="flex max-w-prose flex-col items-start gap-3 text-sm wrap-anywhere">
        <OpeningState opening={holding.opening} timeZone={entity.timeZone} />
        {prepared ? (
          <DiscardOpening
            change={{ ...scope, expectedVersion: prepared.version }}
            disabled={isSaving}
            onAsk={() => setRefusal(null)}
            onSaved={({ superseded }) => {
              startAnew();
              say(
                superseded ? CHANGED_AFTER : "The opening is discarded.",
                true,
              );
            }}
            onRefused={(failure) => {
              startAnew();
              setRefusal({ of: "discard", failure });
            }}
          />
        ) : null}
      </div>
      {entity.today === null || entity.timeZone === null ? (
        <NoTimeZone />
      ) : (
        <DayForm
          today={entity.today}
          timeZone={entity.timeZone}
          preparing={preparing}
        />
      )}
      <p
        ref={status}
        role="status"
        tabIndex={-1}
        className="max-w-prose rounded-sm text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span key={notice.count}>{notice.words}</span>
      </p>
      <Refused {...preparing} />
      <Outcome preparing={preparing} />
    </section>
  );
}
