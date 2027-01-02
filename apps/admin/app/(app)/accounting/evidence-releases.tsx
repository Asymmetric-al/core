"use client";

import type {
  EvidenceReview,
  MonthDecision,
  MonthTreatment,
} from "@asym/api/admin/accounting/evidence-review-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Fragment, useRef, useState } from "react";
import type { ReactNode } from "react";

import { focusSoon } from "./books-form";
import { Moment, useMonthName } from "./moment";
import { MonthSelect } from "./month-select";
import { ReadingFailed, STILL_THE_LAST } from "./reading-failed";
import { CLOSED } from "./release-words";

import type { EvidenceNames } from "./evidence-words";
import type { EvidencePlace } from "./releases-api";
import type { Sending } from "./use-change";

const FIRST: EvidencePlace = {
  monthStart: null,
  after: null,
  treatment: null,
};

export function useEvidencePlace() {
  const heading = useRef<HTMLHeadingElement>(null);
  const [place, setPlace] = useState(FIRST);
  const [round, setRound] = useState(0);

  const startAt = (monthStart: string | null) => {
    setPlace({ ...FIRST, monthStart });
    setRound((made) => made + 1);
  };

  return {
    heading,
    place,
    setPlace,
    round,
    startAt,
    startAgain: () => startAt(null),
  };
}

export interface EvidenceWords {
  sectionId: string;
  title: string;
  about: string;
  names: EvidenceNames;
  counted: (count: number) => string;
  beforeTheBooks: (count: number) => string;
  inOtherCurrency: (count: number) => string;
  part: (review: { stoppedBy: string | null; limit: number }) => string;
}

interface Shown extends EvidenceReview {
  stoppedBy: string | null;
  decision: MonthDecision<string> | null;
}

export interface EvidenceStep {
  checking: boolean;
  chosen: MonthTreatment | null;
  onChoose: (treatment: MonthTreatment | null) => void;
  onCheck: () => void;
  onStartOver: () => void;
}

function Evidence({
  names: { many },
  evidence: { accounts, knownUntil },
}: Pick<EvidenceWords, "names"> & Pick<EvidenceReview, "evidence">) {
  if (accounts === 0 || knownUntil === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Asym hasn’t read everything at your payment processor yet, so {many} may
        still be missing here.
      </p>
    );
  }

  return (
    <p className="text-sm text-muted-foreground">
      Asym has read your payment processor’s {many} up to{" "}
      <Moment at={knownUntil} />.
    </p>
  );
}

export function EvidenceReleases<Review extends Shown>({
  words,
  walk: { heading, place, setPlace, round, startAt },
  reading: { checking, failed, elsewhere, retry },
  review,
  months,
  change,
  above,
  instead,
  children,
}: {
  words: EvidenceWords;
  walk: ReturnType<typeof useEvidencePlace>;
  reading: {
    checking: boolean;
    failed: boolean;
    elsewhere: boolean;
    retry: () => void;
  };
  review: Review | null;
  months: readonly {
    monthStart: string;
    state: keyof typeof CLOSED;
    count: number;
  }[];
  change: {
    sending: Pick<Sending<never>, "pending">;
    saved: ReactNode;
    refused: boolean;
    reset: () => void;
  };
  above?: ReactNode;
  instead?: ReactNode;
  children: (review: Review, step: EvidenceStep) => ReactNode;
}) {
  const nameOf = useMonthName();
  const { pending } = change.sending;
  const { names } = words;

  const chosen =
    review?.monthStart === place.monthStart
      ? review.decision?.treatments.find((one) => one === place.treatment)
      : null;

  const here: EvidencePlace = {
    ...place,
    monthStart: review?.monthStart ?? null,
    treatment: chosen ?? null,
  };

  const startOver = () => {
    if (change.refused) {
      change.reset();
    }
  };

  const walkTo = (after: string | null) => {
    change.reset();
    setPlace({ ...here, after });
    focusSoon(heading);
  };

  const titleOf = (shown: boolean) => {
    if (elsewhere) {
      return STILL_THE_LAST;
    }

    return shown
      ? `These ${names.many} may be old`
      : `Your ${names.many} couldn’t load`;
  };

  return (
    <section aria-labelledby={words.sectionId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={words.sectionId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          {words.title}
        </h2>
        <p className="text-sm text-muted-foreground">{words.about}</p>
      </div>
      {instead ?? (
        <>
          {failed ? (
            <ReadingFailed
              title={titleOf(review !== null)}
              old={review !== null}
              onRetry={retry}
            />
          ) : null}
          {change.saved}
          {above}
          {review ? (
            <>
              {review.monthStart && months.length > 1 ? (
                <MonthSelect
                  label={`Month of the ${names.many}`}
                  items={months.map(({ monthStart, state, count }) => ({
                    value: monthStart,
                    label: `${nameOf(monthStart)}${CLOSED[state]}: ${words.counted(count)}`,
                  }))}
                  chosen={review.monthStart}
                  disabled={pending}
                  onChoose={(monthStart) => {
                    change.reset();
                    startAt(monthStart);
                  }}
                />
              ) : null}
              <Fragment key={`${place.after}-${round}`}>
                {children(review, {
                  checking,
                  chosen: here.treatment,
                  onChoose: (treatment) => {
                    startOver();
                    setPlace({ ...here, treatment });
                  },
                  onCheck: () => setPlace(here),
                  onStartOver: startOver,
                })}
              </Fragment>
              {review.inTheOpening > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {words.beforeTheBooks(review.inTheOpening)}
                </p>
              ) : null}
              {review.inOtherCurrency > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {words.inOtherCurrency(review.inOtherCurrency)}
                </p>
              ) : null}
              <Evidence names={names} evidence={review.evidence} />
              {review.nextAfter || place.after ? (
                <div className="flex flex-col gap-2 text-sm">
                  <p className="text-muted-foreground">{words.part(review)}</p>
                  <div className="flex flex-wrap gap-2">
                    {place.after ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => walkTo(null)}
                      >
                        First {names.many}
                      </Button>
                    ) : null}
                    {review.nextAfter ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => walkTo(review.nextAfter)}
                      >
                        Next {names.many}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
          {review || failed ? null : (
            <div
              role="status"
              aria-label={`Loading the ${names.many} to release`}
            >
              <Skeleton className="h-24 rounded-lg" />
            </div>
          )}
        </>
      )}
    </section>
  );
}
