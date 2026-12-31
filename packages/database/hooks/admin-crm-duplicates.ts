"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";
import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import {
  readErrorStatus,
  readLoadFailure,
  readRefusalKind,
  useListLoadOptions,
} from "../load-failure";
import {
  duplicatePairDetailSchema,
  duplicatePairsPageSchema,
  duplicateScanResponseSchema,
} from "../types/crm-duplicates";
import type {
  DuplicateConfidence,
  DuplicateKindFilter,
  DuplicatePairSummary,
  DuplicateScanResponse,
} from "../types/crm-duplicates";

export const ADMIN_CRM_DUPLICATES_QUERY_KEY = [
  "admin",
  "crm",
  "duplicates",
] as const;

export const ADMIN_CRM_DUPLICATES_LIST_QUERY_KEY = [
  ...ADMIN_CRM_DUPLICATES_QUERY_KEY,
  "list",
] as const;

export const ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY = [
  "admin",
  "crm",
  "duplicates",
  "pair",
] as const;

export interface DuplicatePairsListQuery {
  confidence: readonly DuplicateConfidence[] | null;
  kinds: readonly DuplicateKindFilter[] | null;
  donorId?: string | null;
  limit?: number;
  enabled?: boolean;
}

export type DuplicateScanOutcome =
  | { status: "busy" }
  | { status: "unavailable" }
  | {
      status: "completed";
      filed: { high: number; possible: number; low: number };
      more: boolean;
      crowded: number;
    };

function buildListPath(
  query: DuplicatePairsListQuery,
  after: string | null,
): string {
  const params = new URLSearchParams();

  if (query.confidence && query.confidence.length > 0) {
    params.set("confidence", [...query.confidence].sort().join(","));
  }

  if (query.kinds && query.kinds.length > 0) {
    params.set("kind", [...query.kinds].sort().join(","));
  }

  if (query.donorId) {
    params.set("donorId", query.donorId);
  }

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }

  if (after) {
    params.set("after", after);
  }

  const suffix = params.toString();

  return suffix
    ? `/api/admin/crm/duplicates?${suffix}`
    : "/api/admin/crm/duplicates";
}

async function fetchDuplicatePairsPage(
  query: DuplicatePairsListQuery,
  after: string | null,
  signal: AbortSignal,
) {
  const response = await ownApiFetch(buildListPath(query, after), {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load possible duplicates (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  try {
    return duplicatePairsPageSchema.parse(await response.json());
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }

    throw new Error("We couldn’t read the possible duplicates. Try again.", {
      cause: error,
    });
  }
}

export function useCrmDuplicatePairs(query: DuplicatePairsListQuery) {
  const normalizedKey = {
    confidence:
      query.confidence && query.confidence.length > 0
        ? [...query.confidence].sort()
        : null,
    kinds:
      query.kinds && query.kinds.length > 0 ? [...query.kinds].sort() : null,
    donorId: query.donorId ?? null,
    limit: query.limit ?? 25,
  };

  const result = useInfiniteQuery({
    ...useListLoadOptions(ADMIN_CRM_DUPLICATES_QUERY_KEY),
    enabled: query.enabled ?? true,
    queryKey: [...ADMIN_CRM_DUPLICATES_LIST_QUERY_KEY, normalizedKey],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      await fetchDuplicatePairsPage(normalizedKey, pageParam, signal),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const items: DuplicatePairSummary[] = [];

    for (const page of result.data?.pages ?? []) {
      for (const row of page.rows) {
        if (!seen.has(row.pairId)) {
          seen.add(row.pairId);
          items.push(row);
        }
      }
    }

    return items;
  }, [result.data]);

  const failure = readLoadFailure(result.error, { hasRows: rows.length > 0 });

  const loadMore = () => {
    if (result.hasNextPage && !result.isFetching && !failure.blocking) {
      runDetached(result.fetchNextPage({ cancelRefetch: false }));
    }
  };

  const onRefresh = async () => {
    await result.refetch();
  };

  return {
    rows: failure.blocking ? [] : rows,
    hasMore: result.hasNextPage,
    loadMore,
    onRefresh,
    onRetry: result.isFetchNextPageError
      ? loadMore
      : () => runDetached(onRefresh()),
    isLoading: result.isPending,
    isFetchingMore: result.isFetchingNextPage,
    isUpdating: result.isFetching && !result.isFetchingNextPage,
    loadError: failure.blocking,
    refreshError: failure.retained,
  };
}

async function fetchDuplicatePair(pairId: string, signal: AbortSignal) {
  const response = await ownApiFetch(
    `/api/admin/crm/duplicates/${encodeURIComponent(pairId)}`,
    {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal,
    },
  );

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load possible duplicate pair (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  try {
    return duplicatePairDetailSchema.parse(await response.json());
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }

    throw new Error("We couldn’t read this pair. Try again.", { cause: error });
  }
}

function isFinalPairError(error: Error): boolean {
  return readRefusalKind(error) !== null || readErrorStatus(error) === 400;
}

export function useCrmDuplicatePair(pairId: string | null) {
  const queryClient = useQueryClient();

  const { queryHash } = queryClient.defaultQueryOptions({
    queryKey: ADMIN_CRM_DUPLICATES_QUERY_KEY,
  });

  useEffect(() => {
    const onFocus = () => {
      if (pairId) {
        runDetached(
          queryClient.invalidateQueries({
            queryKey: [...ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY, pairId],
          }),
        );
      }
    };

    if (pairId) {
      window.addEventListener("focus", onFocus);
    }

    return () => {
      if (pairId) {
        window.removeEventListener("focus", onFocus);
      }
    };
  }, [pairId, queryClient]);

  return useQuery({
    meta: { withdrawWithList: queryHash },
    enabled: Boolean(pairId),
    retry: (failureCount, error) =>
      !isFinalPairError(error) && failureCount < 3,
    queryKey: [...ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY, pairId],
    queryFn: async ({ signal }) => {
      if (pairId === null) {
        throw new Error("No pair selected.");
      }

      try {
        return await fetchDuplicatePair(pairId, signal);
      } catch (error) {
        if (error instanceof Error && readErrorStatus(error) === 404) {
          runDetached(
            queryClient.invalidateQueries({
              queryKey: ADMIN_CRM_DUPLICATES_LIST_QUERY_KEY,
              refetchType: "all",
            }),
          );
        }

        throw error;
      }
    },
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}

function toScanOutcome(parsed: DuplicateScanResponse): DuplicateScanOutcome {
  if ("busy" in parsed) {
    return { status: "busy" };
  }

  return {
    status: "completed",
    filed: parsed.filed,
    more: parsed.more,
    crowded: parsed.crowded,
  };
}

const scanUnavailableBodySchema = z.object({
  error: z.literal("duplicate_scan_unavailable"),
});

export function useRunCrmDuplicateScan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (): Promise<DuplicateScanOutcome> => {
      const response = await ownApiFetch("/api/admin/crm/duplicates/scan", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });

      if (response.status === 503) {
        const parsed = scanUnavailableBodySchema.safeParse(
          await response
            .clone()
            .json()
            .catch(() => null),
        );

        if (parsed.success) {
          return { status: "unavailable" };
        }
      }

      if (!response.ok) {
        throw Object.assign(
          new Error(
            await readErrorText(
              response,
              `Failed to run duplicate search (${response.status})`,
            ),
          ),
          { status: response.status },
        );
      }

      return toScanOutcome(
        duplicateScanResponseSchema.parse(await response.json()),
      );
    },
    onSuccess: async (outcome) => {
      if (outcome.status === "completed") {
        const added =
          outcome.filed.high + outcome.filed.possible + outcome.filed.low;

        if (added > 0) {
          await queryClient.invalidateQueries({
            queryKey: ADMIN_CRM_DUPLICATES_LIST_QUERY_KEY,
          });
        }
      }
    },
  });
}
