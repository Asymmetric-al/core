import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  createRelease,
  loadReleaseReview,
  loadReleases,
  releaseListQueryKey,
  reviewQueryKey,
} from "./releases-api";
import { useChange } from "./use-change";

import type {
  ReleaseListAnswer,
  ReleaseSummary,
} from "@asym/api/admin/accounting/releases-answer";
import type { ReleaseAsked, ReviewPlace } from "./releases-api";
import type { ChangeRules } from "./use-change";

export function useReleaseReview(place: ReviewPlace) {
  const { data, isError, refetch } = useQuery({
    queryKey: reviewQueryKey(place),
    queryFn: ({ signal }) => loadReleaseReview(place, signal),
    retry: false,
  });

  return {
    answer: data,
    failed: isError || data?.state === "blocked",
    retry: () => runDetached(refetch()),
  };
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

const rulesFor = (
  legalEntityId: string,
): ChangeRules<ReleaseAsked, readonly ReleaseSummary[]> => ({
  send: createRelease,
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
    saved: "The gifts are posted",
  }),
  overtaken:
    "Somebody else released these gifts first, so your request wasn’t used.",
  finalWords: (stored) =>
    stored === null
      ? "Your earlier request went through, and a release can’t be changed."
      : `Your earlier request went through, and a release can’t be changed. Its reason: “${stored.reason}”`,
});

export function useRelease(
  legalEntityId: string,
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) {
  const change = useChange(rulesFor(legalEntityId), releases, heading, close);
  const { stored } = change.sending;
  const settle = useEffectEvent(() => change.sending.onStored(true));

  useEffect(() => {
    if (stored !== null) {
      settle();
    }
  }, [stored]);

  return change;
}
