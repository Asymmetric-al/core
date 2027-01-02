"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useRef, useState } from "react";

import { focusSoon } from "./books-form";
import { Day, useMonthName } from "./moment";
import { MonthSelect } from "./month-select";
import { ReadingFailed, STILL_THE_LAST } from "./reading-failed";
import { ReleaseItems } from "./release-list";
import { ReleaseReviewSteps } from "./release-review";
import { CLOSED, partWords } from "./release-words";
import { SECTIONS } from "./section-ids";
import { useRelease, useReleaseList, useReleaseReview } from "./use-releases";

import type { ReviewMonth } from "@asym/api/admin/accounting/releases-answer";
import type { ReviewPlace } from "./releases-api";

function MonthChoice({
  months,
  ...choice
}: {
  months: readonly ReviewMonth[];
  chosen: string;
  disabled: boolean;
  onChoose: (periodStart: string) => void;
}) {
  const nameOf = useMonthName();

  const items = months.map(({ periodStart, state, posted, released }) => ({
    value: periodStart,
    label: `${nameOf(periodStart)}${CLOSED[state]}: ${released} of ${posted} released`,
  }));

  return <MonthSelect items={items} {...choice} />;
}

export function Releases({ legalEntityId }: { legalEntityId: string }) {
  const headingId = SECTIONS.releases;
  const heading = useRef<HTMLHeadingElement>(null);

  const [place, setPlace] = useState<Omit<ReviewPlace, "legalEntityId">>({
    periodStart: null,
    after: null,
  });

  const [round, setRound] = useState(0);

  const { answer, last, failed, elsewhere, retry } = useReleaseReview({
    legalEntityId,
    ...place,
  });

  const list = useReleaseList(legalEntityId);

  const change = useRelease(legalEntityId, list.releases ?? [], heading, () =>
    setRound((made) => made + 1),
  );

  const startOver = () => {
    if (change.refused) {
      change.reset();
    }
  };

  const goTo = (next: typeof place) => {
    change.reset();
    setPlace(next);
  };

  const walkTo = (next: typeof place) => {
    goTo(next);
    focusSoon(heading);
  };

  const review = answer?.state === "found" ? answer.review : null;
  const known = last?.state === "found" ? last.review : null;

  const titleOf = (shown: boolean) => {
    if (elsewhere) {
      return STILL_THE_LAST;
    }

    return shown ? "This review may be old" : "Your gifts couldn’t load";
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Releases
        </h2>
        <p className="text-sm text-muted-foreground">
          Review the gifts of a month, then release them. A release posts each
          gift to your books as an entry of its own.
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
      {known && (review || !answer) ? (
        <MonthChoice
          months={(review ?? known).months}
          chosen={review?.periodStart ?? place.periodStart ?? known.periodStart}
          disabled={change.sending.pending}
          onChoose={(periodStart) => goTo({ periodStart, after: null })}
        />
      ) : null}
      {review ? (
        <>
          <ReleaseReviewSteps
            key={`${place.periodStart}-${place.after}-${round}`}
            review={review}
            sending={change.sending}
            onStartOver={startOver}
          >
            {change.problem}
          </ReleaseReviewSteps>
          {review.nextAfter || place.after ? (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-muted-foreground">{partWords(review)}</p>
              <div className="flex flex-wrap gap-2">
                {place.after ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() => walkTo({ ...place, after: null })}
                  >
                    First gifts of the month
                  </Button>
                ) : null}
                {review.nextAfter ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.sending.pending}
                    onClick={() =>
                      walkTo({
                        periodStart: review.periodStart,
                        after: review.nextAfter,
                      })
                    }
                  >
                    Next gifts of the month
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {answer?.state === "nothing_posted" ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No gifts to release yet</EmptyTitle>
            <EmptyDescription>
              Gifts dated from <Day on={answer.openingDate} /> show up here once
              they’re posted in Contributions.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {answer || failed ? null : (
        <div role="status" aria-label="Loading the gifts to release">
          <Skeleton className="h-72 rounded-lg" />
        </div>
      )}
      {list.failed ? (
        <ReadingFailed
          title={
            list.releases
              ? "These releases may be old"
              : "Your releases couldn’t load"
          }
          old={list.releases !== null}
          quiet={failed}
          onRetry={list.retry}
        />
      ) : null}
      {list.releases ? (
        <ReleaseItems legalEntityId={legalEntityId} releases={list.releases} />
      ) : null}
      {list.hasOlder ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={list.loadingOlder}
          focusableWhenDisabled
          onClick={list.loadOlder}
        >
          {list.loadingOlder ? "Loading…" : "Older releases"}
        </Button>
      ) : null}
    </section>
  );
}
