import {
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
  releaseListAnswerSchema,
  releaseReviewAnswerSchema,
} from "@asym/api/admin/accounting/releases-answer";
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

export interface ReleaseAsked {
  legalEntityId: string;
  postedGiftIds: string[];
  reviewSha256: string;
  reason: string;
}

export async function createRelease(body: ReleaseAsked, commandId: string) {
  await writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    releaseCreatedSchema,
    {
      refused: "Nothing was released or posted.",
      unknown:
        "We couldn’t tell whether the gifts were released and posted. You can try again: they won’t be posted twice.",
    },
  );
}
