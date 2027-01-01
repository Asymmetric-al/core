"use client";

import { REFUND_RELEASE_BLOCKED } from "@asym/api/admin/accounting/refund-releases-answer";
import type {
  RefundChoice,
  RefundReview,
  RefundTreatment,
  ReviewedRefund,
} from "@asym/api/admin/accounting/refund-releases-answer";
import type { Shortfall } from "@asym/api/admin/accounting/releases-answer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChangedNotice } from "./changed-notice";
import { ChoiceField } from "./choice-field";
import { oneLine } from "./entries-words";
import { Day, useMonthName } from "./moment";
import {
  REFUND_NAMES,
  STATE_WORDS,
  TREATMENT_WORDS,
  effectInWords,
  listedRefund,
  refundChanges,
  refundsCounted,
  refundsIn,
  refundsInWords,
  whyLeftOut,
} from "./refund-words";
import { GiftOf, RecordedLines } from "./release-lines";
import { Held } from "./release-review";
import { inMoney } from "./release-words";

import type { RefundReleaseAsked } from "./releases-api";
import type { Sending } from "./use-change";

export function Shortfalls({
  shortfalls,
  currency,
  released = false,
}: {
  shortfalls: readonly Shortfall[];
  currency: string;
  released?: boolean;
}) {
  return shortfalls.length === 0 ? null : (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertDescription>
        <p data-slot="alert-title" className="font-medium text-foreground">
          {released
            ? "This release left a donor restriction short"
            : "This leaves a donor restriction short"}
        </p>
        <p>
          More goes back than is left of the gifts with the same donor
          restriction in:
        </p>
        <ul className="list-disc pl-5">
          {shortfalls.map(({ fundId, fundName, amount }) => (
            <li key={fundId} className="wrap-anywhere">
              {fundName ?? "A missionary’s fund"}: {inMoney(amount, currency)}{" "}
              short
            </li>
          ))}
        </ul>
        <p>
          {released
            ? "Talk to your accountant about how to make up for it."
            : "You can still release it. Talk to your accountant about how to make up for it."}
        </p>
      </AlertDescription>
    </Alert>
  );
}

const LATER = "later";

const isTreatment = (value: string): value is RefundTreatment =>
  Object.hasOwn(TREATMENT_WORDS, value);

export type Choices = ReadonlyMap<string, RefundTreatment>;

function MonthChoice({
  refund: { refundId, treatments, firstOpenMonth },
  chosen,
  disabled,
  onChoose,
}: {
  refund: ReviewedRefund;
  chosen: RefundTreatment | undefined;
  disabled: boolean;
  onChoose: (treatment: RefundTreatment | null) => void;
}) {
  const month = useMonthName();

  const words = (treatment: RefundTreatment) =>
    TREATMENT_WORDS[treatment](firstOpenMonth && month(firstOpenMonth));

  return (
    <fieldset disabled={disabled} className="sm:max-w-md">
      <ChoiceField
        id={`${refundId}-month`}
        label="Where does it go in your books?"
        choices={[
          { value: LATER, label: "Not chosen yet" },
          ...treatments.map((value) => ({ value, label: words(value) })),
        ]}
        value={chosen ?? LATER}
        onChange={(value) => onChoose(isTreatment(value) ? value : null)}
      />
    </fieldset>
  );
}

function RefundItem({
  refund,
  openingDate,
  mayChoose,
  chosen,
  disabled,
  onChoose,
}: {
  refund: ReviewedRefund;
  openingDate: string;
  mayChoose: boolean;
  chosen: RefundTreatment | undefined;
  disabled: boolean;
  onChoose: (treatment: RefundTreatment | null) => void;
}) {
  const { event, amount, currency, state, accountingDate } = refund;
  const { happenedOn, recordedOn } = refund;
  const why = state === "in" ? null : whyLeftOut(refund, openingDate);
  const asks = state === "choose" || chosen !== undefined;

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="font-medium tabular-nums">
          {REFUND_NAMES[event]} of {inMoney(amount, currency)}
        </p>
        <Badge variant={state === "in" ? "success" : "outline"}>
          {STATE_WORDS[state]}
        </Badge>
      </div>
      <p className="text-muted-foreground">
        From <GiftOf refund={refund} />.
        {happenedOn ? (
          <>
            {" "}
            The money {event === "refund" ? "went" : "came"} back{" "}
            <Day on={happenedOn} />.
          </>
        ) : null}
        {recordedOn ? (
          <>
            {" "}
            Asym recorded it <Day on={recordedOn} />.
          </>
        ) : null}
      </p>
      {why === null && accountingDate ? (
        <p>
          It goes into your books on <Day on={accountingDate} />
          {refund.treatment === "first_open_month"
            ? ", the first day of the first open month"
            : null}
          . {effectInWords(refund)}
        </p>
      ) : null}
      {why ? (
        <p>
          {why.title}.{" "}
          <span className="text-muted-foreground">
            {state === "choose" && !mayChoose
              ? "Someone who may post to closed months chooses where it goes."
              : why.who}
          </span>
        </p>
      ) : null}
      {asks && mayChoose && refund.treatments.length > 0 ? (
        <MonthChoice
          refund={refund}
          chosen={chosen}
          disabled={disabled}
          onChoose={onChoose}
        />
      ) : null}
    </li>
  );
}

function RefundList({
  review,
  choices,
  disabled,
  onChoose,
}: {
  review: RefundReview;
  choices: Choices;
  disabled: boolean;
  onChoose: (refundId: string, treatment: RefundTreatment | null) => void;
}) {
  return (
    <ul
      aria-label="Refunds not released yet"
      className="flex flex-col divide-y divide-border"
    >
      {review.refunds.map((refund) => (
        <RefundItem
          key={refund.refundId}
          refund={refund}
          openingDate={review.openingDate}
          mayChoose={review.mayChoose}
          chosen={choices.get(refund.refundId)}
          disabled={disabled}
          onChoose={(treatment) => onChoose(refund.refundId, treatment)}
        />
      ))}
    </ul>
  );
}

function Recorded({
  review,
  currency,
}: {
  review: RefundReview;
  currency: string;
}) {
  const { policyVersion, correctionVersion, mappingVersion } = review;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Each refund becomes one entry in your books, in the fund its gift went
        to. The entry of the gift stays as it is.
      </p>
      <RecordedLines
        lines={review.recorded}
        gifts={refundsIn(review).map(listedRefund)}
        currency={currency}
        counted={refundsCounted}
      />
      <p className="text-sm text-muted-foreground">
        By version {policyVersion} of your rules for gifts, version{" "}
        {correctionVersion} of your rules under “When something changes later”
        and version {mappingVersion} of the funds for your missionaries.
      </p>
    </>
  );
}

const STEPS = ["What happened", "How it will be recorded"] as const;

const givenChoices = (refunds: readonly ReviewedRefund[]): RefundChoice[] =>
  refunds.map(({ refundId, treatment }) => ({ refundId, treatment }));

export function RefundReviewSteps({
  review,
  checking,
  choices,
  onChoose,
  onCheck,
  sending,
  onStartOver,
  children,
}: {
  review: RefundReview;
  checking: boolean;
  choices: Choices;
  onChoose: (refundId: string, treatment: RefundTreatment | null) => void;
  onCheck: (periodStart: string | null) => void;
  sending: Sending<RefundReleaseAsked>;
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
  const settling = sending.pending || sending.stored !== null;
  const atRecorded = step === 1;

  const changed =
    atRecorded && !settling && seen.reviewSha256 !== review.reviewSha256;

  const shown = atRecorded && (settling || changed) ? seen : review;
  const included = refundsIn(shown);
  const { reviewSha256, periodStart } = shown;
  const currency = shown.refunds[0]?.currency ?? "usd";
  const month = periodStart ? monthName(periodStart) : "";
  const chosen = included.some(({ refundId }) => choices.has(refundId));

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
      onCheck(review.periodStart);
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
            ? "You can’t release refunds any more. Finance staff and administrators of this organization can."
            : "Finance staff and administrators of this organization can release refunds."}
        </p>
      );
    }

    return asking ? (
      <ChangeForm
        id={`${id}-release`}
        title={`Release and post into ${month}: ${refundsInWords(included)}?`}
        description={`${
          shown.periodState === "soft_closed"
            ? `${month} is soft closed. You may still release refunds into it. `
            : ""
        }You can’t undo this. It posts these refunds to your books, one entry for each, with the accounts and funds you see here.`}
        reasonLabel={
          chosen
            ? "What did you check, and why do they go into this month?"
            : "What did you check?"
        }
        reasonDescription="Your team and your accountant will see this. Don’t name a donor or a missionary here."
        submitLabel="Release and post"
        pendingLabel="Posting…"
        held={changed}
        reasonKept={[reason, setReason]}
        sending={{ ...sending, stored: null }}
        problems={[]}
        changeOf={(checked) => ({
          legalEntityId: shown.legalEntityId,
          refunds: givenChoices(included),
          reviewSha256,
          reason: oneLine(checked),
        })}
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
        Release and post these refunds
      </Button>
    );
  };

  if (step === 0 && review.refunds.length === 0) {
    return (
      <>
        {children}
        <p ref={heading} tabIndex={-1} className="text-sm outline-none">
          No refunds to release.
        </p>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Held blocks={review.blocks} blocked={REFUND_RELEASE_BLOCKED} />
      {changed ? (
        <ChangedNotice
          parts={refundChanges(seen, review)}
          otherwise="Something about these refunds changed."
          counted={refundsCounted}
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
          {changed ? null : (
            <>
              <Shortfalls shortfalls={shown.shortfalls} currency={currency} />
              <Recorded review={shown} currency={currency} />
            </>
          )}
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
            {included.length > 0
              ? `In this release, into ${month}: ${refundsInWords(included)}.`
              : "None of these refunds can be released now."}
          </p>
          <RefundList
            review={review}
            choices={choices}
            disabled={settling}
            onChoose={onChoose}
          />
          <Shortfalls shortfalls={review.shortfalls} currency={currency} />
          {included.length > 0 ? (
            <Button
              className="self-start"
              disabled={checking}
              focusableWhenDisabled
              onClick={() => goTo(1)}
            >
              {checking ? "Checking…" : "Next: how it will be recorded"}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
