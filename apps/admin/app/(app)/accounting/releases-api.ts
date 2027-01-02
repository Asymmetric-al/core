import {
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
  releaseListAnswerSchema,
  releaseReviewAnswerSchema,
} from "@asym/api/admin/accounting/releases-answer";
import { costReviewAnswerSchema } from "@asym/api/admin/accounting/cost-releases-answer";
import type { MonthTreatment } from "@asym/api/admin/accounting/evidence-review-answer";
import { payoutReviewAnswerSchema } from "@asym/api/admin/accounting/payout-releases-answer";
import { refundReviewAnswerSchema } from "@asym/api/admin/accounting/refund-releases-answer";
import type { RefundChoice } from "@asym/api/admin/accounting/refund-releases-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/releases";

const RELEASES_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "releases"] as const;

export const releaseListQueryKey = (legalEntityId: string) =>
  [...RELEASES_QUERY_KEY, "list", legalEntityId] as const;

export interface ReviewPlace {
  legalEntityId: string;
  periodStart: string | null;
  after: string | null;
}

export const reviewQueryKey = ({
  legalEntityId,
  periodStart,
  after,
}: ReviewPlace) =>
  [...RELEASES_QUERY_KEY, "review", legalEntityId, periodStart, after] as const;

export const releaseQueryKey = (legalEntityId: string, releaseId: string) =>
  [...RELEASES_QUERY_KEY, "one", legalEntityId, releaseId] as const;

function addressOf(path: string, given: Record<string, string | null>) {
  const query = new URLSearchParams();

  for (const [name, value] of Object.entries(given)) {
    if (value !== null) {
      query.set(name, value);
    }
  }

  return query.size > 0 ? `${ROUTE}${path}?${query}` : `${ROUTE}${path}`;
}

export function loadReleaseReview(
  { legalEntityId, periodStart, after }: ReviewPlace,
  signal?: AbortSignal,
) {
  return readRoute(
    () =>
      ownApiFetch(addressOf("/review", { legalEntityId, periodStart, after }), {
        signal,
      }),
    releaseReviewAnswerSchema,
    {
      refused: "The gifts to release couldn’t be read.",
      unread: "The gifts to release couldn’t be read.",
    },
  );
}

export function loadReleases(
  legalEntityId: string,
  before: number | null,
  signal?: AbortSignal,
) {
  return readRoute(
    () =>
      ownApiFetch(
        addressOf("", {
          legalEntityId,
          before: before === null ? null : String(before),
        }),
        { signal },
      ),
    releaseListAnswerSchema,
    {
      refused: "Your releases couldn’t be read.",
      unread: "Your releases couldn’t be read.",
    },
  );
}

export function loadRelease(
  legalEntityId: string,
  releaseId: string,
  signal?: AbortSignal,
) {
  return readRoute(
    () =>
      ownApiFetch(addressOf("/release", { legalEntityId, releaseId }), {
        signal,
      }),
    releaseDetailAnswerSchema,
    {
      refused: "This release couldn’t be read.",
      unread: "This release couldn’t be read.",
    },
  );
}

export interface RefundPlace extends ReviewPlace {
  refunds: readonly RefundChoice[];
}

export const refundReviewQueryKey = ({
  legalEntityId,
  periodStart,
  after,
  refunds,
}: RefundPlace) =>
  [
    ...RELEASES_QUERY_KEY,
    "refunds",
    legalEntityId,
    periodStart,
    after,
    refunds,
  ] as const;

export interface EvidencePlace {
  monthStart: string | null;
  after: string | null;
  treatment: MonthTreatment | null;
}

export interface EvidenceOf extends EvidencePlace {
  legalEntityId: string;
}

export const evidenceReviewQueryKey = (
  what: "costs" | "payouts",
  { legalEntityId, monthStart, after, treatment }: EvidenceOf,
) =>
  [
    ...RELEASES_QUERY_KEY,
    what,
    legalEntityId,
    monthStart,
    after,
    treatment,
  ] as const;

const sending = (
  body:
    | RefundPlace
    | EvidenceOf
    | ((
        | ReleaseAsked
        | RefundReleaseAsked
        | CostReleaseAsked
        | PayoutReleaseAsked
      ) & {
        commandId: string;
      }),
  signal?: AbortSignal,
): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  signal,
});

export function loadRefundReview(place: RefundPlace, signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(`${ROUTE}/refunds/review`, sending(place, signal)),
    refundReviewAnswerSchema,
    {
      refused: "The refunds and disputes to release couldn’t be read.",
      unread: "The refunds and disputes to release couldn’t be read.",
    },
  );
}

export function loadCostReview(place: EvidenceOf, signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(`${ROUTE}/costs/review`, sending(place, signal)),
    costReviewAnswerSchema,
    {
      refused: "The fees to release couldn’t be read.",
      unread: "The fees to release couldn’t be read.",
    },
  );
}

export function loadPayoutReview(place: EvidenceOf, signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(`${ROUTE}/payouts/review`, sending(place, signal)),
    payoutReviewAnswerSchema,
    {
      refused: "The payouts to release couldn’t be read.",
      unread: "The payouts to release couldn’t be read.",
    },
  );
}

export interface Reviewed {
  legalEntityId: string;
  reviewSha256: string;
  reason: string;
}

export interface ReleaseAsked extends Reviewed {
  postedGiftIds: string[];
}

export interface RefundReleaseAsked extends Reviewed {
  refunds: RefundChoice[];
}

export interface CostReleaseAsked extends Reviewed {
  costIds: string[];
  treatment: MonthTreatment | null;
}

export interface PayoutReleaseAsked extends Reviewed {
  factIds: string[];
  treatment: MonthTreatment | null;
}

export async function createPayoutRelease(
  body: PayoutReleaseAsked,
  commandId: string,
) {
  await writeRoute(
    () => ownApiFetch(`${ROUTE}/payouts`, sending({ ...body, commandId })),
    releaseCreatedSchema,
    {
      refused: "Nothing was released or posted.",
      unknown:
        "We couldn’t tell whether the payouts were released and posted. You can try again: they won’t be posted twice.",
    },
  );
}

export async function createCostRelease(
  body: CostReleaseAsked,
  commandId: string,
) {
  await writeRoute(
    () => ownApiFetch(`${ROUTE}/costs`, sending({ ...body, commandId })),
    releaseCreatedSchema,
    {
      refused: "Nothing was released or posted.",
      unknown:
        "We couldn’t tell whether the fees were released and posted. You can try again: they won’t be posted twice.",
    },
  );
}

export async function createRefundRelease(
  body: RefundReleaseAsked,
  commandId: string,
) {
  await writeRoute(
    () => ownApiFetch(`${ROUTE}/refunds`, sending({ ...body, commandId })),
    releaseCreatedSchema,
    {
      refused: "Nothing was released or posted.",
      unknown:
        "We couldn’t tell whether the refunds and disputes were released and posted. You can try again: they won’t be posted twice.",
    },
  );
}

export async function createRelease(body: ReleaseAsked, commandId: string) {
  await writeRoute(
    () => ownApiFetch(ROUTE, sending({ ...body, commandId })),
    releaseCreatedSchema,
    {
      refused: "Nothing was released or posted.",
      unknown:
        "We couldn’t tell whether the gifts were released and posted. You can try again: they won’t be posted twice.",
    },
  );
}
