import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";

import { runDetached } from "../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import {
  PLACED_QUERY_KEY,
  decidePlacedGifts,
  loadPlacedFunds,
  loadPlacedLines,
} from "./placed-gifts-api";
import type { DecidePlaced, PlacedIn } from "./placed-gifts-api";

import { PLACED_GIFTS_LIMIT } from "@asym/api/admin/accounting/placed-gifts-answer";
import type { PlacedGift } from "@asym/api/admin/accounting/placed-gifts-answer";
import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function usePlacedFunds() {
  const { data, isError, refetch } = useQuery({
    queryKey: PLACED_QUERY_KEY,
    queryFn: ({ signal }) => loadPlacedFunds(signal),
    retry: false,
  });

  return {
    read: data?.state === "found",
    found:
      data?.state === "found" && data.found.funds.length > 0
        ? data.found
        : null,
    failed: isError || data?.state === "blocked",
    retry: () => runDetached(refetch()),
  };
}

export function usePlacedLines(
  { fundId, towardMissionaries }: PlacedIn,
  shown: boolean,
) {
  const query = useInfiniteQuery({
    queryKey: [...PLACED_QUERY_KEY, fundId, towardMissionaries],
    queryFn: ({ pageParam, signal }) =>
      loadPlacedLines({ fundId, towardMissionaries }, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.state === "found" && last.found.more
        ? pages.length * PLACED_GIFTS_LIMIT
        : undefined,
    enabled: shown,
    retry: false,
  });

  const blocked = query.data?.pages.some((page) => page.state === "blocked");
  const gifts = new Map<string, PlacedGift>();

  for (const page of query.data?.pages ?? []) {
    for (const gift of page.state === "found" ? page.found.lines : []) {
      gifts.set(gift.termsKey, gift);
    }
  }

  return {
    read: query.data !== undefined && !blocked,
    gifts: [...gifts.values()],
    failed: blocked === true || (query.isError && !query.isFetchNextPageError),
    laterFailed: query.isFetchNextPageError,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () => runDetached(query.refetch()),
  };
}

export function useDecidePlaced(onSaved: (command: DecidePlaced) => void) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });

  const reload = () =>
    queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

  return useMutation({
    mutationFn: async (command: DecidePlaced) => {
      const content = JSON.stringify(command);

      if (attempt.current.content !== content) {
        attempt.current = { id: crypto.randomUUID(), content };
      }

      try {
        await decidePlacedGifts(command, attempt.current.id);
      } catch (error) {
        if (!isUnknownOutcome(error)) {
          attempt.current = { id: "", content: "" };
        }

        await reload();

        throw error;
      }

      await reload();
    },
    onSuccess: (_saved, command) => onSaved(command),
  });
}
