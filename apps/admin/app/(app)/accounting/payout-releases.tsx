"use client";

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

export function PayoutReleases({ legalEntityId }: { legalEntityId: string }) {
  const walk = useEvidencePlace();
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
      change={change}
      above={<PayoutDestinations legalEntityId={legalEntityId} />}
    >
      {(shown, step) => (
        <PayoutReviewSteps {...step} review={shown} sending={change.sending}>
          {change.problem}
        </PayoutReviewSteps>
      )}
    </EvidenceReleases>
  );
}
