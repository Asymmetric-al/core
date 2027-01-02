"use client";

import type { ReviewedPayout } from "@asym/api/admin/accounting/payout-releases-answer";
import { Alert, AlertTitle } from "@asym/ui/components/shadcn/alert";
import { CircleCheck } from "lucide-react";
import { useState } from "react";

import { focusSoon } from "./books-form";
import { EvidenceReleases, useEvidencePlace } from "./evidence-releases";
import type { EvidenceWords } from "./evidence-releases";
import { PayoutDestinations } from "./payout-destinations";
import {
  PAYOUTS,
  payoutPartWords,
  payoutsBeforeTheBooks,
  payoutsInOtherCurrency,
  stepsCounted,
} from "./payout-release-words";
import { PayoutReviewSteps } from "./payout-review";
import type { PayoutToPost } from "./payouts-by-hand-api";
import { unansweredPostings } from "./unanswered-postings";
import { PayoutSettling } from "./payouts-by-hand";
import type { PayoutFunds } from "./payouts-by-hand";
import { SECTIONS } from "./section-ids";
import {
  usePayoutRelease,
  usePayoutReview,
  useReleaseList,
} from "./use-releases";

const WORDS: EvidenceWords = {
  sectionId: SECTIONS.payouts,
  title: "Payouts to your bank",
  about:
    "A payout has two steps: it leaves your payment processor, and it arrives at your bank. If it comes back, that’s a third step. Check the steps of a month here, then release them.",
  names: PAYOUTS,
  counted: stepsCounted,
  beforeTheBooks: payoutsBeforeTheBooks,
  inOtherCurrency: payoutsInOtherCurrency,
  part: payoutPartWords,
};

export function PayoutReleases({
  legalEntityId,
  funds,
  canManage,
}: {
  legalEntityId: string;
  funds: PayoutFunds;
  canManage: boolean;
}) {
  const walk = useEvidencePlace();
  const [settling, setSettling] = useState<ReviewedPayout | null>(null);
  const [unanswered] = useState(unansweredPostings<PayoutToPost>);
  const [posted, setPosted] = useState<string | null>(null);
  const reading = usePayoutReview({ legalEntityId, ...walk.place });
  const { releases } = useReleaseList(legalEntityId);

  const change = usePayoutRelease(
    legalEntityId,
    releases ?? [],
    walk.heading,
    walk.startAgain,
  );

  const { answer } = reading;

  if (answer?.state === "books_not_started") {
    return null;
  }

  const review = answer?.state === "found" ? answer.review : null;

  const clearPosted = () => setPosted(null);

  const reset = () => {
    clearPosted();
    change.reset();
  };

  return (
    <EvidenceReleases
      words={WORDS}
      walk={walk}
      reading={reading}
      review={review}
      months={
        review?.months.map(({ payouts: count, ...month }) => ({
          ...month,
          count,
        })) ?? []
      }
      change={{ ...change, reset }}
      above={
        <>
          {posted ? (
            <Alert role="status">
              <CircleCheck aria-hidden="true" />
              <AlertTitle>{posted}</AlertTitle>
            </Alert>
          ) : null}
          <PayoutDestinations legalEntityId={legalEntityId} />
        </>
      }
      instead={
        settling && canManage ? (
          <PayoutSettling
            unanswered={unanswered}
            key={settling.factId}
            legalEntityId={legalEntityId}
            step={settling}
            funds={funds}
            heading={walk.heading}
            onPosted={({ outcome }) => {
              setSettling(null);
              setPosted(
                outcome === "exact_replay"
                  ? "The payout was already posted"
                  : "The payout was posted",
              );
              walk.startAgain();
            }}
            onCancel={() => {
              setSettling(null);
              focusSoon(walk.heading);
            }}
          />
        ) : null
      }
    >
      {(shown, step) => (
        <PayoutReviewSteps
          {...step}
          onStartOver={() => {
            clearPosted();
            step.onStartOver();
          }}
          review={shown}
          sending={{
            ...change.sending,
            send: (asked) => {
              clearPosted();
              change.sending.send(asked);
            },
          }}
          onSettle={
            canManage
              ? (payout) => {
                  reset();
                  setSettling(payout);
                }
              : undefined
          }
        >
          {change.problem}
        </PayoutReviewSteps>
      )}
    </EvidenceReleases>
  );
}
