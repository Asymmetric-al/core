import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import { useQuery } from "@tanstack/react-query";

import { isOutage, readReversal, reversalKey } from "./import-api";
import { askAgain, isWithdrawn } from "./polling";

const POLL_MS: Partial<Record<ReversalAnswer["state"], number>> = {
  preparing: 2000,
  running: 2000,
  stopping: 2000,
};

const WAITING_MS = 5000;

const canAskAgain = (error: Error | null) => error === null || isOutage(error);

function pollEvery(
  shown: ReversalAnswer | undefined,
  error: Error | null,
): number | false {
  if (shown === undefined || !canAskAgain(error)) {
    return false;
  }

  return shown.waiting === null ? (POLL_MS[shown.state] ?? false) : WAITING_MS;
}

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
    refetchInterval: ({ state }) => pollEvery(state.data, state.error),
    refetchOnWindowFocus: ({ state }) =>
      canAskAgain(state.error) ? "always" : false,
  });

  const shown: ReversalAnswer | undefined =
    enabled && !isWithdrawn(found.error) ? found.data : undefined;

  return { found, shown };
}
