"use client";

import { PAYOUT_RELEASE_BLOCKED } from "@asym/api/admin/accounting/payout-releases-answer";
import type {
  PayoutReview,
  ReviewedPayout,
} from "@asym/api/admin/accounting/payout-releases-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import { Day, useDayName } from "./moment";
import { MonthDecided } from "./month-decision";
import {
  LATE_PAYOUT_WORDS,
  PAYOUTS,
  bankName,
  movementInWords,
  payoutChanges,
  payoutLineInWords,
  payoutName,
  payoutsIn,
  payoutsInWords,
  sharedInWords,
  stepsCounted,
  waitInWords,
  waitsByItself,
} from "./payout-release-words";
import { RecordedLines } from "./release-lines";
import { ReviewSteps, isSettling } from "./review-steps";
import { payoutsHref } from "./settlements/payout-address";

import type { EvidenceStep } from "./evidence-releases";
import type { MonthChoosing } from "./month-decision";
import type { PayoutReleaseAsked } from "./releases-api";
import type { Sending } from "./use-change";

function WhyItWaits({ payout }: { payout: ReviewedPayout }) {
  const words = waitInWords(payout, useDayName());

  if (words === null) {
    return null;
  }

  return (
    <>
      <p>
        {words.title}. {words.who}
      </p>
      {payout.waits.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {payout.waits.map((wait) => {
            const { title, who } = movementInWords(
              wait,
              payout.byHand !== null,
            );

            return (
              <li key={`${wait.reason}-${wait.gift ?? ""}`}>
                {title}. <span className="text-muted-foreground">{who}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

function Shares({ payout }: { payout: ReviewedPayout }) {
  const { shares } = payout;

  if (shares.length === 0) {
    return null;
  }

  return (
    <details>
      <summary className="cursor-pointer text-muted-foreground">
        {shares.length === 1 ? "1 fund" : `${shares.length} funds`}
        <span className="sr-only">
          : {payoutName(payout)}, {inDollars(payout.amount)}
        </span>
      </summary>
      <ul className="flex flex-col gap-1 pt-2 pl-4">
        {shares.map(({ fundId, fundName, amount }) => (
          <li
            key={fundId}
            className="flex flex-wrap items-baseline justify-between gap-x-4"
          >
            <span className="wrap-anywhere">
              {fundName ?? "A missionary’s fund"}
            </span>
            <span className="tabular-nums">{inDollars(amount)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

type OnSettle = (payout: ReviewedPayout) => void;

function ForAPerson({
  payout,
  onSettle,
}: {
  payout: ReviewedPayout;
  onSettle: OnSettle | undefined;
}) {
  if (payout.byHand === null) {
    return null;
  }

  return onSettle ? (
    <div className="flex flex-col items-start gap-2 py-1">
      <p>
        Do you know whose money it is? Then you can post this step yourself.
      </p>
      <Button variant="outline" size="sm" onClick={() => onSettle(payout)}>
        Say whose money it is
        <span className="sr-only">
          : {payoutName(payout)}, {inDollars(payout.amount)}
        </span>
      </Button>
    </div>
  ) : (
    <p>
      Finance staff and administrators of this organization can say whose money
      it is, and post it.
    </p>
  );
}

function PayoutItem({
  payout,
  legalEntityId,
  onSettle,
}: {
  payout: ReviewedPayout;
  legalEntityId: string;
  onSettle: OnSettle | undefined;
}) {
  const {
    amount,
    bank,
    failureCode,
    fromTheOpening,
    happenedOn,
    payoutId,
    reversesPayoutId,
  } = payout;

  const name = payoutName(payout);
  const shared = sharedInWords(payout);

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="font-medium">{name}</p>
        <p className="tabular-nums">{inDollars(amount)}</p>
      </div>
      <p className="text-muted-foreground wrap-anywhere">
        {payout.event === "payout_arrived" ? "Expected " : null}
        <Day on={happenedOn} />
        {payout.event === "payout_arrived" &&
        payout.accountingDate !== null &&
        payout.accountingDate !== happenedOn ? (
          <>
            {". In your books "}
            <Day on={payout.accountingDate} />
          </>
        ) : null}
        {bank ? `, ${bankName(bank)}` : null}
        {". "}
        <Link
          href={payoutsHref({ entity: legalEntityId, payout: payoutId })}
          className="underline underline-offset-4"
        >
          See this payout
          <span className="sr-only">
            : {name}, {inDollars(amount)}
          </span>
        </Link>
      </p>
      {fromTheOpening !== null && fromTheOpening !== 0 ? (
        <p>
          {fromTheOpening === amount ? "All" : inDollars(fromTheOpening)} of it
          comes out of your opening balances.
        </p>
      ) : null}
      {shared ? <p>{shared}</p> : null}
      {reversesPayoutId ? <p>It takes back an earlier payout.</p> : null}
      {payout.event === "payout_returned" && failureCode ? (
        <p>Its reason: {failureCode.replaceAll("_", " ")}.</p>
      ) : null}
      <WhyItWaits payout={payout} />
      <ForAPerson payout={payout} onSettle={onSettle} />
      <Shares payout={payout} />
    </li>
  );
}

function PayoutItems({
  label,
  payouts,
  legalEntityId,
  onSettle,
}: {
  label: string;
  payouts: readonly ReviewedPayout[];
  legalEntityId: string;
  onSettle: OnSettle | undefined;
}) {
  return payouts.length === 0 ? null : (
    <ul aria-label={label} className="flex flex-col divide-y divide-border">
      {payouts.map((payout) => (
        <PayoutItem
          key={payout.factId}
          payout={payout}
          legalEntityId={legalEntityId}
          onSettle={onSettle}
        />
      ))}
    </ul>
  );
}

function Happened({
  review,
  onSettle,
  ...choosing
}: MonthChoosing & {
  review: PayoutReview;
  onSettle: OnSettle | undefined;
}) {
  const { legalEntityId, payouts } = review;

  return (
    <>
      <MonthDecided
        {...choosing}
        names={PAYOUTS}
        words={LATE_PAYOUT_WORDS}
        review={review}
        anyIncluded={payoutsIn(review).length > 0}
      />
      <PayoutItems
        label="Payouts not released yet"
        payouts={payouts.filter((one) => !waitsByItself(one))}
        legalEntityId={legalEntityId}
        onSettle={onSettle}
      />
      <PayoutItems
        label="Payouts that wait"
        payouts={payouts.filter(waitsByItself)}
        legalEntityId={legalEntityId}
        onSettle={onSettle}
      />
    </>
  );
}

function Recorded({ review }: { review: PayoutReview }) {
  const { policyVersion, correctionVersion, recorded } = review;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Each step becomes one entry in your books. No income or cost changes:
        the money only moves from one of your accounts to another. That a payout
        arrived is what your payment processor says. You compare it with your
        bank statement under “Bank reconciliation”.
      </p>
      <RecordedLines
        lines={recorded}
        gifts={[]}
        currency="usd"
        wordsOf={payoutLineInWords}
      />
      <p className="text-sm text-muted-foreground">
        By version {policyVersion} of your rules for gifts
        {correctionVersion === null
          ? null
          : ` and version ${correctionVersion} of your rules under “When something changes later”`}
        .
      </p>
    </>
  );
}

const WORDS = {
  what: "payouts",
  posts:
    "It posts these payouts to your books, one entry for each step, with the accounts and the funds you see here.",
};

function includedWords(review: PayoutReview) {
  const included = payoutsIn(review);

  return included.length === 0 ? null : payoutsInWords(included);
}

export function PayoutReviewSteps({
  review,
  chosen,
  onChoose,
  onSettle,
  ...steps
}: EvidenceStep & {
  review: PayoutReview;
  onSettle: OnSettle | undefined;
  sending: Sending<PayoutReleaseAsked>;
  children?: ReactNode;
}) {
  return (
    <ReviewSteps<PayoutReview, PayoutReleaseAsked>
      {...steps}
      review={review}
      anything={review.payouts.length > 0}
      included={includedWords}
      words={WORDS}
      checkedOf={() =>
        chosen === null
          ? "What did you check?"
          : "What did you check, and why do they go into this month?"
      }
      blocked={PAYOUT_RELEASE_BLOCKED}
      counted={stepsCounted}
      changesOf={payoutChanges}
      happened={
        <Happened
          review={review}
          chosen={chosen}
          disabled={isSettling(steps.sending)}
          onChoose={onChoose}
          onSettle={onSettle}
        />
      }
      recorded={Recorded}
      askedOf={(shown, reviewed) => ({
        ...reviewed,
        factIds: payoutsIn(shown).map(({ factId }) => factId),
        treatment: shown.decision?.treatment ?? null,
      })}
    />
  );
}
