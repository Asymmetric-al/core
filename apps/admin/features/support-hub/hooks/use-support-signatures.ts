"use client";

import { supportSignaturesAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import { supportApiGet } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportSignature } from "../types";

interface UseSupportSignaturesReturn {
  data: SupportSignature[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportSignatures(
  agentId?: string | null,
): UseSupportSignaturesReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.signatures,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/signatures",
          supportSignaturesAnswer,
        )
      ).signatures,
    ...useSupportReadOptions(supportHubQueryKeys.signatures),
  });

  const load = readSupportLoad(query);

  const data = React.useMemo<SupportSignature[]>(() => {
    const rows = load.data ?? [];

    if (!agentId) {
      return rows;
    }

    return rows.filter(
      (row) => row.ownerAgentId === null || row.ownerAgentId === agentId,
    );
  }, [agentId, load.data]);

  return { ...load, data };
}
