import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  createCostRelease,
  createPayoutRelease,
  createRefundRelease,
  createRelease,
  evidenceReviewQueryKey,
  loadCostReview,
  loadPayoutReview,
  loadRefundReview,
  loadReleaseReview,
  loadReleases,
  refundReviewQueryKey,
  releaseListQueryKey,
  reviewQueryKey,
} from "./releases-api";
import { useChange } from "./use-change";

import type {
  ReleaseListAnswer,
  ReleaseSummary,
} from "@asym/api/admin/accounting/releases-answer";
import type {
  EvidenceOf,
  RefundPlace,
  Reviewed,
  ReviewPlace,
} from "./releases-api";
import type { ChangeRules } from "./use-change";

function useLastAnswer<Answer extends { state: string }>(
  legalEntityId: string,
  answer: Answer | undefined,
) {
  const [last, setLast] = useState<{ of: string; answer: Answer } | null>(null);

  if (answer?.state === "found" && answer !== last?.answer) {
    setLast({ of: legalEntityId, answer });
  }

  return last?.of === legalEntityId ? last.answer : undefined;
}

export function useReleaseReview(place: ReviewPlace) {
  const { data, isError, refetch } = useQuery({
    queryKey: reviewQueryKey(place),
    queryFn: ({ signal }) => loadReleaseReview(place, signal),
    retry: false,
  });

  const last = useLastAnswer(place.legalEntityId, data);
  const failed = isError || data?.state === "blocked";
  const unread = data === undefined || data.state === "blocked";

  return {
    answer: failed && unread ? last : data,
    last,
    failed,
    elsewhere: failed && data === undefined && last !== undefined,
    retry: () => runDetached(refetch()),
  };
}

function useCheckedAnswer<Answer extends { state: string }>(
  legalEntityId: string,
  {
    data,
    isError,
    isPlaceholderData,
  }: {
    data: Answer | undefined;
    isError: boolean;
    isPlaceholderData: boolean;
  },
  retry: () => void,
) {
  const last = useLastAnswer(legalEntityId, data);
  const failed = isError || data?.state === "blocked";
  const unread = data === undefined || data.state === "blocked";

  return {
    answer: failed && unread ? last : data,
    checking: isPlaceholderData,
    failed,
    elsewhere: failed && data === undefined && last !== undefined,
    retry,
  };
}

export function useRefundReview(place: RefundPlace) {
  const reading = useQuery({
    queryKey: refundReviewQueryKey(place),
    queryFn: ({ signal }) => loadRefundReview(place, signal),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return useCheckedAnswer(place.legalEntityId, reading, () =>
    runDetached(reading.refetch()),
  );
}

export function useCostReview(place: EvidenceOf) {
  const reading = useQuery({
    queryKey: evidenceReviewQueryKey("costs", place),
    queryFn: ({ signal }) => loadCostReview(place, signal),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return useCheckedAnswer(place.legalEntityId, reading, () =>
    runDetached(reading.refetch()),
  );
}

export function usePayoutReview(place: EvidenceOf) {
  const reading = useQuery({
    queryKey: evidenceReviewQueryKey("payouts", place),
    queryFn: ({ signal }) => loadPayoutReview(place, signal),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return useCheckedAnswer(place.legalEntityId, reading, () =>
    runDetached(reading.refetch()),
  );
}

const FIRST: number | null = null;

const releasesIn = (pages: readonly ReleaseListAnswer[]) =>
  pages.flatMap((page) => (page.state === "found" ? page.list.releases : []));

export function useReleaseList(legalEntityId: string) {
  const list = useInfiniteQuery({
    queryKey: releaseListQueryKey(legalEntityId),
    queryFn: ({ pageParam, signal }) =>
      loadReleases(legalEntityId, pageParam, signal),
    initialPageParam: FIRST,
    getNextPageParam: (page) =>
      page.state === "found" ? page.list.nextBefore : null,
    retry: false,
  });

  return {
    releases: list.data ? releasesIn(list.data.pages) : null,
    failed:
      list.isError ||
      (list.data?.pages.some(({ state }) => state === "blocked") ?? false),
    retry: () => runDetached(list.refetch()),
    hasOlder: list.hasNextPage,
    loadingOlder: list.isFetchingNextPage,
    loadOlder: () => runDetached(list.fetchNextPage()),
  };
}

const rulesFor = <Asked extends Reviewed>(
  legalEntityId: string,
  what: "gifts" | "refunds and disputes" | "fees" | "payouts",
  send: (change: Asked, commandId: string) => Promise<void>,
): ChangeRules<Asked, readonly ReleaseSummary[]> => ({
  send,
  latest: (queryClient) => {
    const latest = queryClient.getQueryData<InfiniteData<ReleaseListAnswer>>(
      releaseListQueryKey(legalEntityId),
    );

    return latest ? releasesIn(latest.pages) : null;
  },
  fateOf: ({ change }, releases) => {
    const made = releases.find(
      ({ reviewSha256 }) => reviewSha256 === change.reviewSha256,
    );

    if (!made) {
      return "unknown";
    }

    return made.reason === change.reason ? "stored" : "overtaken";
  },
  titlesOf: () => ({
    refused: "Nothing was posted",
    lost: "The release isn’t confirmed",
    saved: `The ${what} are posted`,
  }),
  overtaken: `Somebody else released these ${what} first, so your request wasn’t used.`,
  finalWords: (stored) =>
    stored === null
      ? "Your earlier request went through, and a release can’t be changed."
      : `Your earlier request went through, and a release can’t be changed. Its reason: “${stored.reason}”`,
});

function useReleaseOf<Asked extends Reviewed>(
  rules: ChangeRules<Asked, readonly ReleaseSummary[]>,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) {
  const change = useChange(rules, releases, heading, close);
  const { stored } = change.sending;
  const settle = useEffectEvent(() => change.sending.onStored(true));

  useEffect(() => {
    if (stored !== null) {
      settle();
    }
  }, [stored]);

  return change;
}

export const useRelease = (
  legalEntityId: string,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) =>
  useReleaseOf(
    rulesFor(legalEntityId, "gifts", createRelease),
    releases,
    heading,
    close,
  );

export const useRefundRelease = (
  legalEntityId: string,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) =>
  useReleaseOf(
    rulesFor(legalEntityId, "refunds and disputes", createRefundRelease),
    releases,
    heading,
    close,
  );

export const useCostRelease = (
  legalEntityId: string,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) =>
  useReleaseOf(
    rulesFor(legalEntityId, "fees", createCostRelease),
    releases,
    heading,
    close,
  );

export const usePayoutRelease = (
  legalEntityId: string,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) =>
  useReleaseOf(
    rulesFor(legalEntityId, "payouts", createPayoutRelease),
    releases,
    heading,
    close,
  );
