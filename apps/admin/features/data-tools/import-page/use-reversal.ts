import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import { useQuery } from "@tanstack/react-query";

import { isOutage, readReversal, reversalKey } from "./import-api";
import { askAgain, isWithdrawn } from "./polling";

const PREPARING_MS = 2000;

const canAskAgain = (error: Error | null) => error === null || isOutage(error);

export function useReversal(
  importId: string,
  hidden: boolean,
  enabled: boolean,
) {
  const found = useQuery({
    queryKey: reversalKey(importId, hidden),
    queryFn: async ({ signal }) => await readReversal(importId, signal),
    enabled,
    retry: askAgain,
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: ({ state }) =>
      state.data?.state === "preparing" && canAskAgain(state.error)
        ? PREPARING_MS
        : false,
    refetchOnWindowFocus: ({ state }) =>
      canAskAgain(state.error) ? "always" : false,
  });

  const shown: ReversalAnswer | undefined =
    enabled && !isWithdrawn(found.error) ? found.data : undefined;

  return { found, shown };
}
