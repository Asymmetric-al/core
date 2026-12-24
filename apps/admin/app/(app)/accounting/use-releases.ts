import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  RELEASE_LIST_QUERY_KEY,
  createRelease,
  loadReleaseReview,
  loadReleases,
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

export function useReleaseList() {
  const list = useInfiniteQuery({
    queryKey: RELEASE_LIST_QUERY_KEY,
    queryFn: ({ pageParam, signal }) => loadReleases(pageParam, signal),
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

const RULES: ChangeRules<ReleaseAsked, readonly ReleaseSummary[]> = {
  send: createRelease,
  latest: (queryClient) => {
    const latest = queryClient.getQueryData<InfiniteData<ReleaseListAnswer>>(
      RELEASE_LIST_QUERY_KEY,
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
    refused: "Nothing was released",
    lost: "The release isn’t confirmed",
    saved: "The gifts were released",
  }),
  overtaken:
    "Somebody else released these gifts first, so your request wasn’t used.",
};

export const useRelease = (
  releases: readonly ReleaseSummary[],
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => useChange(RULES, releases, heading, close);
