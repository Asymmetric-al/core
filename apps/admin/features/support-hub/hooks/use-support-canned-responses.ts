"use client";

import { supportCannedResponsesAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportCannedResponse } from "@asym/database/hooks";

interface UseSupportCannedResponsesReturn {
  data: SupportCannedResponse[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportCannedResponses(options?: {
  enabled: boolean;
}): UseSupportCannedResponsesReturn {
  const query = useQuery({
    ...options,
    queryKey: supportHubQueryKeys.cannedResponses,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/canned-responses",
          supportCannedResponsesAnswer,
        )
      ).cannedResponses,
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
