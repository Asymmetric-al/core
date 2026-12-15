"use client";

import { supportAutomationRulesAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportAutomationRule } from "../types";

interface UseSupportAutomationRulesReturn {
  data: SupportAutomationRule[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

/**
 * Thin wrapper around the server-owned automation-rules route. Keeps the
 * support feature on the same shape while persistence lives in `packages/api`.
 */
export function useSupportAutomationRules(): UseSupportAutomationRulesReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.automationRules,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/automation-rules",
          supportAutomationRulesAnswer,
        )
      ).automationRules,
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
