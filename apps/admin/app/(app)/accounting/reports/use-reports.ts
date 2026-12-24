import type {
  AccountingReport,
  Behind,
  ReportLine,
} from "@asym/api/admin/accounting/reports-answer";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { runDetached } from "../../_lib/route-guards";
import {
  gapsQueryKey,
  linesQueryKey,
  loadGaps,
  loadLines,
  loadReport,
  reportQueryKey,
} from "./reports-api";
import type { ReportPlace } from "./reports-api";

const AS_READ = Number.POSITIVE_INFINITY;

export function useReport(
  place: ReportPlace,
  onMonthChosen: (lastMonth: string) => void,
) {
  const queryClient = useQueryClient();
  const { legalEntityId, firstMonth, lastMonth } = place;

  const query = useQuery({
    queryKey: reportQueryKey(place),
    queryFn: ({ signal }) => loadReport(place, signal),
    placeholderData: keepPreviousData,
    staleTime: AS_READ,
    retry: false,
  });

  const { data, isPlaceholderData } = query;

  const chosen =
    lastMonth === null && !isPlaceholderData && data?.state === "found"
      ? data.report.lastMonth
      : null;

  useEffect(() => {
    if (chosen !== null && data) {
      queryClient.setQueryData(
        reportQueryKey({ legalEntityId, firstMonth, lastMonth: chosen }),
        data,
      );
      onMonthChosen(chosen);
    }
  }, [chosen, data, firstMonth, legalEntityId, onMonthChosen, queryClient]);

  return query;
}

export function useGaps({ legalEntityId, lastMonth }: AccountingReport) {
  return useQuery({
    queryKey: gapsQueryKey(legalEntityId, lastMonth),
    queryFn: ({ signal }) => loadGaps(legalEntityId, lastMonth, signal),
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useLines(report: AccountingReport, behind: Behind) {
  const queryClient = useQueryClient();
  const { legalEntityId, lastMonth } = report;

  const query = useInfiniteQuery({
    queryKey: linesQueryKey(report, behind),
    queryFn: ({ pageParam, signal }) =>
      loadLines(report, behind, pageParam, signal),
    initialPageParam: null as Pick<ReportLine, "entryId" | "ordinal"> | null,
    getNextPageParam: ({ more, lines }) => (more ? lines.at(-1) : undefined),
    staleTime: AS_READ,
    retry: false,
  });

  const newer = query.data?.pages.at(-1)?.newer ?? 0;

  useEffect(() => {
    if (newer > 0) {
      runDetached(
        queryClient.invalidateQueries({
          queryKey: gapsQueryKey(legalEntityId, lastMonth),
        }),
      );
    }
  }, [lastMonth, legalEntityId, newer, queryClient]);

  return {
    newer,
    first: query.data?.pages[0] ?? null,
    lines: query.data?.pages.flatMap((page) => page.lines) ?? [],
    error: query.error,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => runDetached(query.fetchNextPage()),
    retry: () =>
      runDetached(
        query.isFetchNextPageError ? query.fetchNextPage() : query.refetch(),
      ),
  };
}
