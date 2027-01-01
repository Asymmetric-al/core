"use client";

import type { PeriodState } from "@asym/api/admin/accounting/periods-answer";
import type { ReleaseHeld } from "@asym/api/admin/accounting/releases-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";

import { focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChangedNotice } from "./changed-notice";
import { oneLine } from "./entries-words";
import { useMonthName } from "./moment";
import { Held } from "./release-review";

import type { ChangedPart } from "./changed-notice";
import type { Reviewed } from "./releases-api";
import type { Sending } from "./use-change";

interface Reviewable {
  legalEntityId: string;
  periodStart: string | null;
  periodState: PeriodState | null;
  mayRelease: boolean;
  blocks: ReleaseHeld[];
  reviewSha256: string | null;
}

export interface StepWords {
  what: string;
  nothing?: string;
  posts: string;
  privacy?: string;
}

export const isSettling = ({
  pending,
  stored,
}: Pick<Sending<Reviewed>, "pending" | "stored">) => pending || stored !== null;

const STEPS = ["What happened", "How it will be recorded"] as const;

export function ReviewSteps<Review extends Reviewable, Asked extends Reviewed>({
  review,
  checking,
  anything,
  included,
  words: { what, nothing = `No ${what} to release.`, posts, privacy },
  checkedOf,
  blocked,
  counted,
  changesOf,
  happened,
  recorded: Recorded,
  askedOf,
  onCheck,
  sending,
  onStartOver,
  children,
}: {
  review: Review;
  checking: boolean;
  anything: boolean;
  included: (review: Review) => string | null;
  words: StepWords;
  checkedOf: (review: Review) => string;
  blocked: Parameters<typeof Held>[0]["blocked"];
  counted: (count: number) => string;
  changesOf: (seen: Review, now: Review) => readonly ChangedPart[];
  happened: ReactNode;
  recorded: ComponentType<{ review: Review }>;
  askedOf: (review: Review, reviewed: Reviewed) => Asked;
  onCheck: (review: Review) => void;
  sending: Sending<Asked>;
  onStartOver: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const monthName = useMonthName();
  const heading = useRef<HTMLHeadingElement>(null);
  const [seen, setSeen] = useState(review);
  const [step, setStep] = useState<0 | 1>(0);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const settling = isSettling(sending);
  const atRecorded = step === 1;

  const changed =
    atRecorded && !settling && seen.reviewSha256 !== review.reviewSha256;

  const shown = atRecorded && (settling || changed) ? seen : review;
  const { reviewSha256, periodStart } = shown;
  const month = periodStart ? monthName(periodStart) : "";
  const sums = included(shown);

  const formOpen =
    asking && atRecorded && shown.mayRelease && reviewSha256 !== null;

  const mayNoLonger = asking && atRecorded && !shown.mayRelease;

  useEffect(() => {
    if (mayNoLonger) {
      heading.current?.focus();
    }
  }, [mayNoLonger]);

  const goTo = (next: 0 | 1) => {
    onStartOver();
    setStep(next);
    setAsking(false);
    focusSoon(heading);

    if (step === 0) {
      setSeen(review);
      onCheck(review);
    }
  };

  const release = () => {
    if (reviewSha256 === null || (changed && !asking)) {
      return null;
    }

    if (!shown.mayRelease) {
      return (
        <p id={`${id}-who`} className="text-sm text-muted-foreground">
          {asking
            ? `You can’t release ${what} any more. Finance staff and administrators of this organization can.`
            : `Finance staff and administrators of this organization can release ${what}.`}
        </p>
      );
    }

    return asking ? (
      <ChangeForm
        id={`${id}-release`}
        title={`Release and post into ${month}: ${sums}?`}
        description={`${
          shown.periodState === "soft_closed"
            ? `${month} is soft closed. You may still release ${what} into it. `
            : ""
        }You can’t undo this. ${posts}`}
        reasonLabel={checkedOf(shown)}
        reasonDescription={privacy}
        submitLabel="Release and post"
        pendingLabel="Posting…"
        held={changed}
        reasonKept={[reason, setReason]}
        sending={{ ...sending, stored: null }}
        problems={[]}
        changeOf={(given) =>
          askedOf(shown, {
            legalEntityId: shown.legalEntityId,
            reviewSha256,
            reason: oneLine(given),
          })
        }
        onCancel={() => goTo(1)}
      >
        {children}
      </ChangeForm>
    ) : (
      <Button
        className="self-start"
        onClick={() => {
          onStartOver();
          setAsking(true);
        }}
      >
        Release and post these {what}
      </Button>
    );
  };

  if (step === 0 && !anything) {
    return (
      <>
        {children}
        <p ref={heading} tabIndex={-1} className="text-sm outline-none">
          {nothing}
        </p>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Held blocks={review.blocks} blocked={blocked} />
      {changed ? (
        <ChangedNotice
          parts={changesOf(seen, review)}
          otherwise={`Something about these ${what} changed.`}
          counted={counted}
          takesFocus={asking}
          quiet={Boolean(children)}
          onReviewAgain={() => goTo(0)}
        />
      ) : null}
      {formOpen ? null : children}
      <h3
        ref={heading}
        tabIndex={-1}
        aria-describedby={mayNoLonger ? `${id}-who` : undefined}
        className="text-base font-medium outline-none"
      >
        <span className="text-muted-foreground">
          Step {atRecorded ? 2 : 1} of 2:
        </span>{" "}
        {STEPS[step]}
      </h3>
      {atRecorded ? (
        <>
          {changed ? null : <Recorded review={shown} />}
          {release()}
          {formOpen || changed ? null : (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => goTo(0)}
            >
              Back to what happened
            </Button>
          )}
        </>
      ) : (
        <>
          <p className="text-sm">
            {sums === null
              ? `None of these ${what} can be released now.`
              : `In this release, into ${month}: ${sums}.`}
          </p>
          {happened}
          {sums === null ? null : (
            <Button
              className="self-start"
              disabled={checking}
              focusableWhenDisabled
              onClick={() => goTo(1)}
            >
              {checking ? "Checking…" : "Next: how it will be recorded"}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
