"use client";

import type {
  CostReview,
  CostTreatment,
} from "@asym/api/admin/accounting/cost-releases-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useRef, useState } from "react";

import { focusSoon } from "./books-form";
import { CostReviewSteps } from "./cost-review";
import {
  costPartWords,
  costsBeforeTheBooks,
  costsCounted,
  costsInOtherCurrency,
} from "./cost-words";
import { Moment, useMonthName } from "./moment";
import { MonthSelect } from "./month-select";
import { ReadingFailed, STILL_THE_LAST } from "./reading-failed";
import { CLOSED } from "./release-words";
import { useCostRelease, useCostReview, useReleaseList } from "./use-releases";

interface Place {
  monthStart: string | null;
  after: string | null;
  treatment: CostTreatment | null;
}

const FIRST: Place = { monthStart: null, after: null, treatment: null };

function Evidence({
  evidence: { accounts, knownUntil },
}: Pick<CostReview, "evidence">) {
  if (accounts === 0 || knownUntil === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Asym hasn’t read everything at your payment processor yet, so fees may
        still be missing here.
      </p>
    );
  }

  return (
    <p className="text-sm text-muted-foreground">
      Asym has read your payment processor’s fees up to{" "}
      <Moment at={knownUntil} />.
    </p>
  );
}

export function CostReleases({ legalEntityId }: { legalEntityId: string }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const nameOf = useMonthName();
  const [place, setPlace] = useState(FIRST);
  const [round, setRound] = useState(0);

  const { answer, checking, failed, elsewhere, retry } = useCostReview({
    legalEntityId,
    ...place,
  });

  const { releases } = useReleaseList(legalEntityId);

  const change = useCostRelease(legalEntityId, releases ?? [], heading, () => {
    setRound((made) => made + 1);
    setPlace(FIRST);
  });

  const startOver = () => {
    if (change.refused) {
      change.reset();
    }
  };

  const goTo = (next: Place) => {
    change.reset();
    setPlace(next);
  };

  const goToMonth = (monthStart: string) => {
    goTo({ ...FIRST, monthStart });
    setRound((made) => made + 1);
  };

  const review = answer?.state === "found" ? answer.review : null;

  const chosen =
    review?.monthStart === place.monthStart
      ? review.decision?.treatments.find((one) => one === place.treatment)
      : null;

  const here: Place = {
    ...place,
    monthStart: review?.monthStart ?? null,
    treatment: chosen ?? null,
  };

  const walkTo = (after: string | null) => {
    goTo({ ...here, after });
    focusSoon(heading);
  };

  const titleOf = (shown: boolean) => {
    if (elsewhere) {
      return STILL_THE_LAST;
    }

    return shown ? "These fees may be old" : "Your fees couldn’t load";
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
          Processing fees
        </h2>
        <p className="text-sm text-muted-foreground">
          What your payment processor charges is a cost of your organization.
          Check the fees of a month here, then release them.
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
          {review.monthStart && review.months.length > 1 ? (
            <MonthSelect
              label="Month of the fees"
              items={review.months.map(({ monthStart, state, costs }) => ({
                value: monthStart,
                label: `${nameOf(monthStart)}${CLOSED[state]}: ${costsCounted(costs)}`,
              }))}
              chosen={review.monthStart}
              disabled={change.sending.pending}
              onChoose={goToMonth}
            />
          ) : null}
          <CostReviewSteps
            key={`${place.after}-${round}`}
            review={review}
            checking={checking}
            chosen={here.treatment}
            onChoose={(treatment) => {
              startOver();
              setPlace({ ...here, treatment });
            }}
            onCheck={() => setPlace(here)}
            sending={change.sending}
            onStartOver={startOver}
          >
            {change.problem}
          </CostReviewSteps>
          {review.inTheOpening > 0 ? (
            <p className="text-sm text-muted-foreground">
              {costsBeforeTheBooks(review.inTheOpening)}
            </p>
          ) : null}
          {review.inOtherCurrency > 0 ? (
            <p className="text-sm text-muted-foreground">
              {costsInOtherCurrency(review.inOtherCurrency)}
            </p>
          ) : null}
          <Evidence evidence={review.evidence} />
          {review.nextAfter || place.after ? (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-muted-foreground">{costPartWords(review)}</p>
              <div className="flex flex-wrap gap-2">
                {place.after ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() => walkTo(null)}
                  >
                    First fees
                  </Button>
                ) : null}
                {review.nextAfter ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() => walkTo(review.nextAfter)}
                  >
                    Next fees
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {answer || failed ? null : (
        <div role="status" aria-label="Loading the fees to release">
          <Skeleton className="h-24 rounded-lg" />
        </div>
      )}
    </section>
  );
}
