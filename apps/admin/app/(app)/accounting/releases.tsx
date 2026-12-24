"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useRef, useState } from "react";

import { Day, useMonthName } from "./moment";
import { ReadingFailed } from "./reading-failed";
import { ReleaseItems } from "./release-list";
import { ReleaseReviewSteps } from "./release-review";
import { useRelease, useReleaseList, useReleaseReview } from "./use-releases";

import type { ReviewMonth } from "@asym/api/admin/accounting/releases-answer";
import type { ReviewPlace } from "./releases-api";

const CLOSED: Record<ReviewMonth["state"], string> = {
  open: "",
  soft_closed: ", soft closed",
  hard_closed: ", hard closed",
};

function MonthChoice({
  months,
  chosen,
  disabled,
  onChoose,
}: {
  months: readonly ReviewMonth[];
  chosen: string;
  disabled: boolean;
  onChoose: (periodStart: string) => void;
}) {
  const id = useId();
  const nameOf = useMonthName();

  const items = months.map(({ periodStart, state, posted, released }) => ({
    value: periodStart,
    label: `${nameOf(periodStart)}${CLOSED[state]}: ${released} of ${posted} released`,
  }));

  return (
    <div className="sm:max-w-sm">
      <Field>
        <FieldLabel htmlFor={id}>Month</FieldLabel>
        <Select
          value={chosen}
          items={items}
          disabled={disabled}
          onValueChange={(next) => {
            if (next) {
              onChoose(next);
            }
          }}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  );
}

export function Releases({ legalEntityId }: { legalEntityId: string }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  const [place, setPlace] = useState<Omit<ReviewPlace, "legalEntityId">>({
    periodStart: null,
    after: null,
  });

  const [round, setRound] = useState(0);

  const { answer, failed, retry } = useReleaseReview({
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

  const review = answer?.state === "found" ? answer.review : null;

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
          Review the gifts of a month, then release them. A release fixes which
          gifts go into your books and how. “Released” isn’t “posted”: Asym
          can’t record releases in your books yet.
        </p>
      </div>
      {failed ? (
        <ReadingFailed
          title={review ? "This review may be old" : "Your gifts couldn’t load"}
          old={review !== null}
          onRetry={retry}
        />
      ) : null}
      {change.savedUnseen}
      {review ? (
        <>
          <MonthChoice
            months={review.months}
            chosen={review.periodStart}
            disabled={change.pending}
            onChoose={(periodStart) => goTo({ periodStart, after: null })}
          />
          <ReleaseReviewSteps
            key={`${place.periodStart}-${place.after}-${round}`}
            review={review}
            pending={change.pending}
            onSend={change.send}
            onStartOver={startOver}
          >
            {change.problem}
          </ReleaseReviewSteps>
          {review.nextAfter || place.after ? (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-muted-foreground">
                This looks at {review.limit} gifts at a time.
              </p>
              <div className="flex flex-wrap gap-2">
                {place.after ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.pending}
                    onClick={() => goTo({ ...place, after: null })}
                  >
                    First gifts of the month
                  </Button>
                ) : null}
                {review.nextAfter ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.pending}
                    onClick={() =>
                      goTo({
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
