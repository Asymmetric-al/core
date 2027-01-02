import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { readReversal, reversalKey } from "./import-api";
import { useOwnPress } from "./own-changes";
import { askAgain, canAskAgain, isWithdrawn } from "./polling";
import { standsAs } from "./reversal-standing";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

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
        Math.max(WAITING_MS, new Date(changesAt).getTime() - Date.now()),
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

export const readReversalAgain = async (
  client: QueryClient,
  importId: string,
) => {
  await Promise.all(
    [false, true].map(async (hidden) => {
      await client.invalidateQueries({
        queryKey: reversalKey(importId, hidden),
      });
    }),
  );
};

export function useFollowedReversal(importId: string, hidden: boolean) {
  const last = useOwnPress(importId);

  const mayBeBehind =
    last?.outcome === "accepted" || isUnknownOutcome(last?.outcome);

  return {
    ...useReversal(importId, hidden, true, mayBeBehind ? last?.at : undefined),
    last,
  };
}

export type FollowedReversal = ReturnType<typeof useFollowedReversal>;
