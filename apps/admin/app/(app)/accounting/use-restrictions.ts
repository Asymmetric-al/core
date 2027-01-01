"use client";

import type {
  AskedReview,
  DonorRestrictions,
  EvidenceLine,
} from "@asym/api/admin/accounting/restrictions-answer";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { TERMS_QUERY_KEY, loadDonorTerms } from "./donor-terms-api";
import {
  RESTRICTIONS_QUERY_KEY,
  loadEvidence,
  loadRestrictions,
  saveReview,
} from "./restrictions-api";
import { setAsideId } from "./restrictions-words";
import { useChange } from "./use-change";

import type { EntriesScope } from "./accounting-api";
import type { ReviewToSave } from "./restrictions-api";
import type { Fate } from "./use-change";

const listKey = ({ legalEntityId }: EntriesScope, fundId: string | null) =>
  [...RESTRICTIONS_QUERY_KEY, "list", legalEntityId, fundId] as const;

const setAsideKey = ({ legalEntityId }: EntriesScope, shown: number) =>
  [...RESTRICTIONS_QUERY_KEY, "set-aside", legalEntityId, shown] as const;

export function useRestrictions(
  scope: EntriesScope,
  fundId: string | null = null,
  enabled = true,
) {
  const query = useInfiniteQuery({
    queryKey: listKey(scope, fundId),
    queryFn: ({ pageParam, signal }) =>
      loadRestrictions(scope, fundId, { skip: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: ({ more }, pages) =>
      more
        ? pages.reduce((sum, page) => sum + page.restrictions.length, 0)
        : undefined,
    enabled,
    retry: false,
  });

  return {
    first: query.data?.pages[0] ?? null,
    restrictions: query.data?.pages.flatMap((page) => page.restrictions) ?? [],
    failed: query.isError && !query.isFetchNextPageError,
    moreFailed: query.isFetchNextPageError,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function useSetAside(
  scope: EntriesScope,
  first: DonorRestrictions | null,
) {
  const [asked, setAsked] = useState(false);
  const shown = first?.setAside ?? [];
  const count = first?.setAsideCount ?? 0;

  const query = useInfiniteQuery({
    queryKey: setAsideKey(scope, shown.length),
    queryFn: ({ pageParam, signal }) =>
      loadRestrictions(scope, null, { setAsideSkip: pageParam }, signal),
    initialPageParam: shown.length,
    getNextPageParam: ({ setAside, setAsideCount }, _pages, skipped) =>
      setAside.length > 0 && skipped + setAside.length < setAsideCount
        ? skipped + setAside.length
        : undefined,
    enabled: asked && count > shown.length,
    retry: false,
  });

  const older = asked
    ? (query.data?.pages.flatMap(({ setAside }) => setAside) ?? [])
    : [];

  return {
    items: [
      ...new Map(
        [...shown, ...older].map((item) => [setAsideId(item), item]),
      ).values(),
    ],
    count,
    more:
      count > shown.length &&
      (query.data === undefined || !asked || query.hasNextPage),
    failed: asked && query.isError,
    loading:
      query.isFetching && older.length === 0 ? asked : query.isFetchingNextPage,
    loadMore: () => {
      if (!asked) {
        setAsked(true);
      } else if (query.data === undefined) {
        runDetached(query.refetch());
      } else {
        runDetached(query.fetchNextPage());
      }
    },
  };
}

export function useTermsShown(enabled = true) {
  const { data, isError, refetch } = useQuery({
    queryKey: TERMS_QUERY_KEY,
    queryFn: ({ signal }) => loadDonorTerms(signal),
    enabled,
    retry: false,
  });

  return {
    terms: data?.state === "found" ? data.terms : null,
    failed: isError && data === undefined,
    retry: () => runDetached(refetch()),
  };
}

export function useEvidence({ legalEntityId }: EntriesScope, fundId: string) {
  const query = useInfiniteQuery({
    queryKey: [...RESTRICTIONS_QUERY_KEY, "evidence", legalEntityId, fundId],
    queryFn: ({ pageParam, signal }) =>
      loadEvidence({ legalEntityId }, fundId, pageParam, signal),
    initialPageParam: null as Pick<EvidenceLine, "entryId" | "ordinal"> | null,
    getNextPageParam: ({ more, lines }) => (more ? lines.at(-1) : undefined),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return {
    lines: query.isPlaceholderData
      ? []
      : (query.data?.pages.flatMap((page) => page.lines) ?? []),
    loading: query.isPending || query.isPlaceholderData,
    failed: query.isError,
    more: query.hasNextPage && !query.isPlaceholderData,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function reviewFate(
  { finding, restriction, line, reason }: AskedReview,
  { setAside, setAsideCount }: DonorRestrictions,
): Fate {
  const held = setAside.find(
    (one) =>
      (one.entryId ?? null) === (line?.entryId ?? null) &&
      (one.ordinal ?? null) === (line?.ordinal ?? null) &&
      (one.restrictionKey ?? null) === (restriction?.restrictionKey ?? null) &&
      (restriction === null || one.fundId === restriction.fundId),
  );

  if (finding === "open_again") {
    if (held !== undefined) {
      return "unknown";
    }

    return setAside.length >= setAsideCount ? "stored" : "later";
  }

  if (held?.finding !== finding) {
    return "unknown";
  }

  if (held.reason === null) {
    return "later";
  }

  return held.reason === reason ? "stored" : "unknown";
}

export const useReview = (
  scope: EntriesScope,
  shown: DonorRestrictions | null,
  heading: RefObject<HTMLHeadingElement | null>,
  onSaved: () => void,
) =>
  useChange<ReviewToSave, DonorRestrictions | null>(
    {
      send: saveReview,
      latest: (queryClient) =>
        queryClient.getQueryData<InfiniteData<DonorRestrictions, number>>(
          listKey(scope, null),
        )?.pages[0] ?? null,
      fateOf: ({ change }, latest) =>
        latest === null ? "unknown" : reviewFate(change.review, latest),
      titlesOf: ({ review }) =>
        review.finding === "open_again"
          ? {
              refused: "This wasn’t taken back",
              lost: "This isn’t confirmed",
              saved: "This was taken back",
            }
          : {
              refused: "This wasn’t set aside",
              lost: "This isn’t confirmed",
              saved: "This was set aside",
            },
      overtaken: "Something changed. Check what the page shows now.",
    },
    shown,
    heading,
    onSaved,
  );
