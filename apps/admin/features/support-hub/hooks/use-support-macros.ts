"use client";

import { supportMacrosAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import { supportApiGet } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportMacro } from "@asym/database/hooks";

interface UseSupportMacrosReturn {
  data: SupportMacro[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportMacros(): UseSupportMacrosReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.macros,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/macros", supportMacrosAnswer))
        .macros,
    ...useSupportReadOptions(supportHubQueryKeys.macros),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}
