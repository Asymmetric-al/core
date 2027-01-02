"use client";

import type { RefundTreatment } from "@asym/api/admin/accounting/refund-releases-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { focusSoon } from "./books-form";
import { useMonthName } from "./moment";
import { MonthSelect } from "./month-select";
import { ReadingFailed, STILL_THE_LAST } from "./reading-failed";
import { RefundReviewSteps } from "./refund-review";
import { openingInWords, refundPartWords } from "./refund-words";
import { CLOSED } from "./release-words";
import { SECTIONS } from "./section-ids";
import {
  useRefundRelease,
  useRefundReview,
  useReleaseList,
} from "./use-releases";

import type { Choices } from "./refund-review";

const NO_CHOICES: Choices = new Map();

interface Place {
  periodStart: string | null;
  after: string | null;
}

export function RefundReleases({
  legalEntityId,
  children,
}: {
  legalEntityId: string;
  children?: ReactNode;
}) {
  const headingId = SECTIONS.refunds;
  const heading = useRef<HTMLHeadingElement>(null);
  const nameOf = useMonthName();
  const [place, setPlace] = useState<Place>({ periodStart: null, after: null });
  const [choices, setChoices] = useState(NO_CHOICES);
  const [round, setRound] = useState(0);

  const refunds = useMemo(
    () =>
      [...choices].map(([refundId, treatment]) => ({ refundId, treatment })),
    [choices],
  );

  const { answer, checking, failed, elsewhere, retry } = useRefundReview({
    legalEntityId,
    ...place,
    refunds,
  });

  const { releases } = useReleaseList(legalEntityId);

  const change = useRefundRelease(
    legalEntityId,
    releases ?? [],
    heading,
    () => {
      setRound((made) => made + 1);
      setChoices(NO_CHOICES);
      setPlace((now) => ({ ...now, periodStart: null }));
    },
  );

  const startOver = () => {
    if (change.refused) {
      change.reset();
    }
  };

  const goTo = (next: Place) => {
    change.reset();
    setPlace(next);
  };

  const choose = (refundId: string, treatment: RefundTreatment | null) => {
    const next = new Map(choices);

    if (treatment === null) {
      next.delete(refundId);
    } else {
      next.set(refundId, treatment);
    }

    startOver();
    setChoices(next);
  };

  const goToMonth = (periodStart: string) => {
    goTo({ ...place, periodStart });
    setRound((made) => made + 1);
  };

  const stayIn = (periodStart: string | null) =>
    setPlace((now) => ({ ...now, periodStart }));

  const walkTo = (after: string | null) => {
    goTo({ periodStart: null, after });
    focusSoon(heading);
  };

  const review = answer?.state === "found" ? answer.review : null;

  const titleOf = (shown: boolean) => {
    if (elsewhere) {
      return STILL_THE_LAST;
    }

    return shown
      ? "These refunds and disputes may be old"
      : "Your refunds and disputes couldn’t load";
  };

  if (answer?.state === "books_not_started") {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Refunds and disputes
        </h2>
        <p className="text-sm text-muted-foreground">
          When money of a released gift goes back, or somebody disputes the
          gift, check it here, then release it. It gets an entry of its own.
        </p>
      </div>
      {failed ? (
        <ReadingFailed
          title={titleOf(review !== null)}
          old={review !== null}
          onRetry={retry}
        />
      ) : null}
      {change.saved}
      {review ? (
        <>
          {review.periodStart && review.months.length > 1 ? (
            <MonthSelect
              label="Month in your books"
              items={review.months.map(
                ({ periodStart, state, refunds: n }) => ({
                  value: periodStart,
                  label: `${nameOf(periodStart)}${CLOSED[state]}: ${n.toLocaleString("en-US")} to release`,
                }),
              )}
              chosen={review.periodStart}
              disabled={change.sending.pending}
              onChoose={goToMonth}
            />
          ) : null}
          <RefundReviewSteps
            key={`${place.after}-${round}`}
            review={review}
            checking={checking}
            choices={choices}
            onChoose={choose}
            onCheck={stayIn}
            sending={change.sending}
            onStartOver={startOver}
          >
            {change.problem}
          </RefundReviewSteps>
          {review.inTheOpening > 0 ? (
            <p className="text-sm text-muted-foreground">
              {openingInWords(review.inTheOpening)}
            </p>
          ) : null}
          {review.nextAfter || place.after ? (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-muted-foreground">{refundPartWords(review)}</p>
              <div className="flex flex-wrap gap-2">
                {place.after ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() => walkTo(null)}
                  >
                    First part
                  </Button>
                ) : null}
                {review.nextAfter ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() => walkTo(review.nextAfter)}
                  >
                    Next part
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {answer || failed ? null : (
        <div
          role="status"
          aria-label="Loading the refunds and disputes to release"
        >
          <Skeleton className="h-24 rounded-lg" />
        </div>
      )}
      {children}
    </section>
  );
}
