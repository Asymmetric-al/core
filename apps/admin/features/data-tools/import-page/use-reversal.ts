import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { readReversal, reversalKey } from "./import-api";
import { askAgain, canAskAgain, isWithdrawn } from "./polling";
import { standsAs } from "./reversal-standing";

const POLL_MS: Partial<Record<ReversalAnswer["state"], number>> = {
  preparing: 2000,
  running: 2000,
  stopping: 2000,
};

const BEHIND_MS = 2000;
const WAITING_MS = 5000;
const LONGEST_MS = 60 * 60 * 1000;

const untilItChanges = (changesAt: string | null): number | false =>
  changesAt === null
    ? false
    : Math.min(
        LONGEST_MS,
        Math.max(WAITING_MS, Date.parse(changesAt) - Date.now()),
      );

function pollEvery(
  shown: ReversalAnswer | undefined,
  error: Error | null,
  left: string | undefined,
): number | false {
  if (shown === undefined || !canAskAgain(error)) {
    return false;
  }

  if (standsAs(shown) === left) {
    return BEHIND_MS;
  }

  return shown.waiting === null
    ? (POLL_MS[shown.state] ?? untilItChanges(shown.changesAt))
    : WAITING_MS;
}

export function useReversal(
  importId: string,
  hidden: boolean,
  enabled: boolean,
  left?: string,
) {
  const found = useQuery({
    queryKey: reversalKey(importId, hidden),
    queryFn: async ({ signal }) => await readReversal(importId, signal),
    enabled,
    retry: askAgain,
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: ({ state }) => pollEvery(state.data, state.error, left),
    refetchOnWindowFocus: ({ state }) =>
      canAskAgain(state.error) ? "always" : false,
  });

  const shown: ReversalAnswer | undefined =
    enabled && !isWithdrawn(found.error) ? found.data : undefined;

  return { found, shown };
}

export function useFollowedReversal(importId: string, hidden: boolean) {
  const [left, setLeft] = useState<string>();
  const { found, shown } = useReversal(importId, hidden, true, left);

  return { found, shown, left, onAccepted: setLeft };
}

export type FollowedReversal = ReturnType<typeof useFollowedReversal>;
