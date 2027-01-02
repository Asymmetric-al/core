import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { readReversal, reversalKey } from "./import-api";
import { askAgain, canAskAgain, isWithdrawn } from "./polling";

const POLL_MS: Partial<Record<ReversalAnswer["state"], number>> = {
  preparing: 2000,
  running: 2000,
  stopping: 2000,
};

const BEHIND_MS = 2000;
const WAITING_MS = 5000;

function pollEvery(
  shown: ReversalAnswer | undefined,
  error: Error | null,
  outdated: ReversalAnswer | undefined,
): number | false {
  if (shown === undefined || !canAskAgain(error)) {
    return false;
  }

  if (shown === outdated) {
    return BEHIND_MS;
  }

  return shown.waiting === null ? (POLL_MS[shown.state] ?? false) : WAITING_MS;
}

export function useReversal(
  importId: string,
  hidden: boolean,
  enabled: boolean,
  outdated?: ReversalAnswer,
) {
  const found = useQuery({
    queryKey: reversalKey(importId, hidden),
    queryFn: async ({ signal }) => await readReversal(importId, signal),
    enabled,
    retry: askAgain,
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: ({ state }) =>
      pollEvery(state.data, state.error, outdated),
    refetchOnWindowFocus: ({ state }) =>
      canAskAgain(state.error) ? "always" : false,
  });

  const shown: ReversalAnswer | undefined =
    enabled && !isWithdrawn(found.error) ? found.data : undefined;

  return { found, shown };
}

export function useFollowedReversal(importId: string, hidden: boolean) {
  const client = useQueryClient();
  const [outdated, setOutdated] = useState<ReversalAnswer>();
  const { found, shown } = useReversal(importId, hidden, true, outdated);

  return {
    found,
    shown,
    isBehind: shown !== undefined && shown === outdated,
    onAccepted: () => {
      setOutdated(
        client.getQueryData<ReversalAnswer>(reversalKey(importId, hidden)),
      );
    },
  };
}

export type FollowedReversal = ReturnType<typeof useFollowedReversal>;
