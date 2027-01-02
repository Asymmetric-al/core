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
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { ChoiceField } from "./choice-field";
import { Day, useDayName, useMonthName } from "./moment";
import {
  HAPPENED,
  REFUND_NAMES,
  STATE_WORDS,
  TREATMENT_WORDS,
  aboveInWords,
  effectInWords,
  movesInWords,
  listedRefund,
  refundChanges,
  refundsCounted,
  refundsIn,
  refundsInWords,
  whyLeftOut,
} from "./refund-words";
import { GiftOf, RecordedLines } from "./release-lines";
import { inMoney } from "./release-words";
import { ReviewSteps, isSettling } from "./review-steps";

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
  const dayName = useDayName();
  const { event, amount, currency, state, accountingDate } = refund;
  const { happenedOn, recordedOn } = refund;
  const why = state === "in" ? null : whyLeftOut(refund, openingDate, dayName);
  const above = aboveInWords(refund);
  const moves = movesInWords(refund);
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
            {HAPPENED[event]} <Day on={happenedOn} />.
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
      {moves ? <p>{moves}</p> : null}
      {above ? <p>{above}</p> : null}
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
      aria-label="Refunds and disputes not released yet"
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

const currencyOf = ({ refunds }: RefundReview) => refunds[0]?.currency ?? "usd";

function Recorded({ review }: { review: RefundReview }) {
  const { policyVersion, correctionVersion, mappingVersion } = review;
  const currency = currencyOf(review);

  return (
    <>
      <Shortfalls shortfalls={review.shortfalls} currency={currency} />
      <p className="text-sm text-muted-foreground">
        Each of these becomes one entry in your books, in the fund its gift went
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

const WORDS = {
  what: "refunds and disputes",
  nothing: "No refunds or disputes to release.",
  posts:
    "It posts these refunds and disputes to your books, one entry for each, with the accounts and funds you see here.",
  privacy:
    "Your team and your accountant will see this. Don’t name a donor or a missionary here.",
};

const givenChoices = (refunds: readonly ReviewedRefund[]): RefundChoice[] =>
  refunds.map(({ refundId, treatment }) => ({ refundId, treatment }));

function includedWords(review: RefundReview) {
  const included = refundsIn(review);

  return included.length === 0 ? null : refundsInWords(included);
}

export function RefundReviewSteps({
  review,
  choices,
  onChoose,
  onCheck,
  ...steps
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
  return (
    <ReviewSteps<RefundReview, RefundReleaseAsked>
      {...steps}
      review={review}
      anything={review.refunds.length > 0}
      included={includedWords}
      words={WORDS}
      checkedOf={(shown) =>
        refundsIn(shown).some(({ refundId }) => choices.has(refundId))
          ? "What did you check, and why do they go into this month?"
          : "What did you check?"
      }
      blocked={REFUND_RELEASE_BLOCKED}
      counted={refundsCounted}
      changesOf={refundChanges}
      happened={
        <>
          <RefundList
            review={review}
            choices={choices}
            disabled={isSettling(steps.sending)}
            onChoose={onChoose}
          />
          <Shortfalls
            shortfalls={review.shortfalls}
            currency={currencyOf(review)}
          />
        </>
      }
      recorded={Recorded}
      askedOf={(shown, reviewed) => ({
        ...reviewed,
        refunds: givenChoices(refundsIn(shown)),
      })}
      onCheck={({ periodStart }) => onCheck(periodStart)}
    />
  );
}
