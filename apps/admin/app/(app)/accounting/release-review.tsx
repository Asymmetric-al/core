"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle, CircleCheck, CircleDashed } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { oneLine } from "./entries-words";
import { Day, Moment, useMonthName } from "./moment";
import { GiftList, RecordedLines } from "./release-lines";
import {
  differences,
  giftsInWords,
  heldInWords,
  includedIn,
  inMoney,
  leftOutGroups,
  returnedInWords,
  statesOf,
  sumsOf,
} from "./release-words";

import type {
  ReleaseReview,
  Tally,
} from "@asym/api/admin/accounting/releases-answer";
import type { ReleaseAsked } from "./releases-api";
import type { Differences } from "./release-words";
import type { Sending } from "./use-change";

function States({ review }: { review: ReleaseReview }) {
  return (
    <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
      {statesOf(review).map(({ name, met, says }) => {
        const Icon = met ? CircleCheck : CircleDashed;

        return (
          <div key={name} className="flex items-center justify-between gap-4">
            <dt>{name}</dt>
            <dd>
              <Badge variant={met ? "success" : "outline"}>
                <Icon aria-hidden="true" />
                {says}
              </Badge>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Held({ blocks }: Pick<ReleaseReview, "blocks">) {
  return blocks.length === 0 ? null : (
    <Alert role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Settle this before a release</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {blocks.map((block) => (
            <li key={`${block.cause}-${block.accountRole}-${block.reason}`}>
              {heldInWords(block)}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function Changed({
  changed: { dropped, added },
  takesFocus,
  quiet,
  onReviewAgain,
}: {
  changed: Differences;
  takesFocus: boolean;
  quiet: boolean;
  onReviewAgain: () => void;
}) {
  const again = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (takesFocus) {
      again.current?.focus();
    }
  }, [takesFocus]);

  return (
    <Alert variant="warning" role={quiet ? "note" : "alert"}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Changed since you looked</AlertTitle>
      <AlertDescription>
        {dropped.length > 0 ? (
          <div>
            <p>
              No longer in this release: {giftsInWords(dropped.length)},{" "}
              {sumsOf(dropped)}.
            </p>
            <GiftList gifts={dropped} label="no longer in this release" />
          </div>
        ) : null}
        {added.length > 0 ? (
          <div>
            <p>
              New in this release: {giftsInWords(added.length)}, {sumsOf(added)}
              .
            </p>
            <GiftList gifts={added} label="new in this release" />
          </div>
        ) : null}
        {dropped.length + added.length === 0 ? (
          <p>
            Something about these gifts, how they are recorded, or Asym’s check
            of them changed.
          </p>
        ) : null}
        <Button
          ref={again}
          type="button"
          variant="outline"
          size="sm"
          onClick={onReviewAgain}
        >
          Review again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function TotalRow({
  name,
  tally: { gifts, amount },
  currency,
}: {
  name: string;
  tally: Tally;
  currency: string;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
      <dt>{name}</dt>
      <dd className="tabular-nums">
        {giftsInWords(gifts)}, {inMoney(amount, currency)}
      </dd>
    </div>
  );
}

function Totals({ totals }: Pick<ReleaseReview, "totals">) {
  return totals.map(
    ({ currency, posted, released, included, leftOut, elsewhere }) => (
      <dl
        key={currency}
        className="flex flex-col divide-y divide-border text-sm"
      >
        <TotalRow
          name={
            totals.length > 1
              ? `Posted this month (${currency.toUpperCase()})`
              : "Posted this month"
          }
          tally={posted}
          currency={currency}
        />
        {released.gifts > 0 ? (
          <TotalRow
            name="Released already"
            tally={released}
            currency={currency}
          />
        ) : null}
        <TotalRow name="In this release" tally={included} currency={currency} />
        <TotalRow name="Left out" tally={leftOut} currency={currency} />
        {elsewhere.gifts > 0 ? (
          <TotalRow
            name="Not looked at yet"
            tally={elsewhere}
            currency={currency}
          />
        ) : null}
      </dl>
    ),
  );
}

function LeftOut({ gifts }: Pick<ReleaseReview, "gifts">) {
  const headingId = useId();
  const groups = leftOutGroups(gifts);

  return groups.length === 0 ? null : (
    <div className="flex flex-col gap-1">
      <h4 id={headingId} className="text-sm font-medium">
        Left out, and why
      </h4>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border text-sm"
      >
        {groups.map((group) => (
          <li key={group.key} className="flex flex-col gap-0.5 py-2">
            <div className="flex flex-wrap justify-between gap-x-4">
              <p>{group.title}</p>
              <p className="tabular-nums">{sumsOf(group.gifts)}</p>
            </div>
            <p className="text-muted-foreground">{group.who}</p>
            <GiftList gifts={group.gifts} label={group.title} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Completeness({ review }: { review: ReleaseReview }) {
  const { source, beforeOpening, openingDate } = review;

  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p>
        This counts gifts that are posted in Contributions. Gifts still waiting
        there aren’t in these totals.
        {source.provedAt ? (
          <>
            {" "}
            Asym last checked this source <Moment at={source.provedAt} />.
          </>
        ) : null}
      </p>
      {beforeOpening > 0 ? (
        <p>
          {giftsInWords(beforeOpening)} dated before your books opened on{" "}
          <Day on={openingDate} /> can’t be released.
        </p>
      ) : null}
    </div>
  );
}

function nothingInWords({ gifts, months, periodStart }: ReleaseReview) {
  const month = months.find((one) => one.periodStart === periodStart);

  if (gifts.length > 0) {
    return "None of these gifts can be released now.";
  }

  return month?.posted === month?.released
    ? "Every gift of this month is released."
    : "No more gifts to release in this part.";
}

function WentBack({ gifts }: Pick<ReleaseReview, "gifts">) {
  const says = returnedInWords(gifts);

  return says ? <p className="text-sm">{says}</p> : null;
}

function Happened({
  review,
  onNext,
}: {
  review: ReleaseReview;
  onNext: () => void;
}) {
  const included = includedIn(review);

  return (
    <>
      <Totals totals={review.totals} />
      {included.length > 0 ? (
        <GiftList gifts={included} label="in this release" />
      ) : (
        <p className="text-sm">{nothingInWords(review)}</p>
      )}
      <WentBack gifts={included} />
      <LeftOut gifts={review.gifts} />
      <Completeness review={review} />
      {included.length > 0 ? (
        <Button className="self-start" onClick={onNext}>
          Next: how it will be recorded
        </Button>
      ) : null}
    </>
  );
}

function Recorded({ review }: { review: ReleaseReview }) {
  const month = useMonthName()(review.periodStart);
  const included = includedIn(review);
  const currency = included[0]?.currency ?? "usd";
  const { policyVersion, mappingVersion, mappingPolicyVersion } = review;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Each gift becomes one entry in your books, on its own gift date in{" "}
        {month}.
      </p>
      <WentBack gifts={included} />
      <RecordedLines
        lines={review.recorded}
        gifts={included}
        currency={currency}
      />
      {policyVersion !== null && mappingVersion !== null ? (
        <p className="text-sm text-muted-foreground">
          By version {policyVersion} of your rules and version {mappingVersion}{" "}
          of the funds for your missionaries.
          {mappingPolicyVersion === policyVersion
            ? null
            : " Those funds were chosen under earlier rules and still count."}
        </p>
      ) : null}
    </>
  );
}

const STEPS = ["What happened", "How it will be recorded"] as const;

export function ReleaseReviewSteps({
  review,
  sending,
  onStartOver,
  children,
}: {
  review: ReleaseReview;
  sending: Sending<ReleaseAsked>;
  onStartOver: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const month = useMonthName()(review.periodStart);
  const heading = useRef<HTMLHeadingElement>(null);
  const [seen, setSeen] = useState(review);
  const [step, setStep] = useState<0 | 1>(0);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const settling = sending.pending || sending.stored !== null;
  const changed = settling ? null : differences(seen, review);
  const included = includedIn(review);
  const { reviewSha256 } = review;
  const atRecorded = step === 1 && included.length > 0;

  const formOpen =
    asking &&
    atRecorded &&
    review.mayRelease &&
    reviewSha256 !== null &&
    changed === null;

  const mayNoLonger =
    asking && atRecorded && !review.mayRelease && changed === null;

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
  };

  const release = () => {
    if (changed || reviewSha256 === null || !atRecorded) {
      return null;
    }

    if (!review.mayRelease) {
      return (
        <p id={`${id}-who`} className="text-sm text-muted-foreground">
          {asking
            ? "You can’t release gifts any more. Finance staff and administrators of this organization can."
            : "Finance staff and administrators of this organization can release gifts."}
        </p>
      );
    }

    return asking ? (
      <ChangeForm
        id={`${id}-release`}
        title={`Release and post ${giftsInWords(included.length)} of ${month}, ${sumsOf(included)}?`}
        description={`${
          review.periodState === "soft_closed"
            ? `${month} is soft closed. You may still release gifts into it. `
            : ""
        }You can’t undo this. It posts these gifts to your books, one entry for each, with the accounts and funds you see here.`}
        reasonLabel="What did you check?"
        reasonDescription="Your team and your accountant will see this. Don’t name a donor or a missionary here."
        submitLabel="Release and post"
        pendingLabel="Posting…"
        sending={{ ...sending, stored: null }}
        problems={[]}
        reasonKept={[reason, setReason]}
        changeOf={(given) => ({
          legalEntityId: review.legalEntityId,
          postedGiftIds: included.map(({ postedGiftId }) => postedGiftId),
          reviewSha256,
          reason: oneLine(given),
        })}
        onCancel={() => {
          setReason("");
          goTo(1);
        }}
      >
        {children}
      </ChangeForm>
    ) : (
      <Button
        onClick={() => {
          onStartOver();
          setAsking(true);
        }}
      >
        Release and post these gifts
      </Button>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <States review={review} />
      <Held blocks={review.blocks} />
      {changed ? (
        <Changed
          changed={changed}
          takesFocus={asking}
          quiet={Boolean(children)}
          onReviewAgain={() => {
            setSeen(review);
            goTo(0);
          }}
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
        {STEPS[atRecorded ? 1 : 0]}
      </h3>
      {atRecorded ? (
        <>
          <Recorded review={review} />
          {release()}
          {formOpen ? null : (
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
        <Happened review={review} onNext={() => goTo(1)} />
      )}
    </div>
  );
}
