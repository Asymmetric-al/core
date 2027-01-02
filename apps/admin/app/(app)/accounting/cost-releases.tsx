"use client";

import { CostReviewSteps } from "./cost-review";
import {
  COSTS,
  costPartWords,
  costsBeforeTheBooks,
  costsCounted,
  costsInOtherCurrency,
} from "./cost-words";
import { EvidenceReleases, useEvidencePlace } from "./evidence-releases";
import type { EvidenceWords } from "./evidence-releases";
import { SECTIONS } from "./section-ids";
import { useCostRelease, useCostReview, useReleaseList } from "./use-releases";

const WORDS: EvidenceWords = {
  sectionId: SECTIONS.costs,
  title: "Processing fees",
  about:
    "What your payment processor charges is a cost of your organization. Check the fees of a month here, then release them.",
  names: COSTS,
  counted: costsCounted,
  beforeTheBooks: costsBeforeTheBooks,
  inOtherCurrency: costsInOtherCurrency,
  part: costPartWords,
};

export function CostReleases({ legalEntityId }: { legalEntityId: string }) {
  const walk = useEvidencePlace();
  const reading = useCostReview({ legalEntityId, ...walk.place });
  const { releases } = useReleaseList(legalEntityId);

  const change = useCostRelease(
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
        review?.months.map(({ costs: count, ...month }) => ({
          ...month,
          count,
        })) ?? []
      }
      change={change}
    >
      {(shown, step) => (
        <CostReviewSteps {...step} review={shown} sending={change.sending}>
          {change.problem}
        </CostReviewSteps>
      )}
    </EvidenceReleases>
  );
}
