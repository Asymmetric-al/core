"use client";

import { supportLabelsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportLabel } from "@asym/database/hooks";

interface UseSupportLabelsReturn {
  data: SupportLabel[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportLabels(): UseSupportLabelsReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.labels,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/labels", supportLabelsAnswer))
        .labels,
    ...supportApiQueryDefaults,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}
