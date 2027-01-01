import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  skipToken,
  useIsMutating,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";

import { importScope } from "./import-api";

interface LostChange {
  readonly id: string;
  readonly isConfirm: boolean;
}

interface OwnChanges {
  readonly savedIn: number;
  readonly lost: readonly LostChange[];
}

const NONE: OwnChanges = { savedIn: 0, lost: [] };

const keyOf = (importId: string) =>
  ["data-tools", "own-changes", importId] as const;

const known = (client: QueryClient, importId: string): OwnChanges =>
  client.getQueryData<OwnChanges>(keyOf(importId)) ?? NONE;

const keep = (
  client: QueryClient,
  importId: string,
  changed: Partial<OwnChanges>,
) => {
  client.setQueryData<OwnChanges>(keyOf(importId), {
    ...known(client, importId),
    ...changed,
  });
};

export const keepSavedIn = (
  client: QueryClient,
  importId: string,
  revision: number,
) => {
  const { savedIn } = known(client, importId);

  keep(client, importId, { savedIn: Math.max(savedIn, revision) });
};

const keepLost = (
  client: QueryClient,
  importId: string,
  change: LostChange,
) => {
  const { lost } = known(client, importId);

  keep(client, importId, { lost: [...lost, change] });
};

const takeLost = (
  client: QueryClient,
  importId: string,
  { id }: LostChange,
): boolean => {
  const { lost } = known(client, importId);
  const left = lost.filter((each) => each.id !== id);

  keep(client, importId, { lost: left });

  return left.length < lost.length;
};

export const forgetLost = (client: QueryClient, importId: string) => {
  keep(client, importId, { lost: [] });
};

export function useLostChanges(importId: string | undefined) {
  const client = useQueryClient();
  const isLeft = useRef(false);
  const untold = useRef<readonly (() => void)[]>([]);

  useLayoutEffect(() => {
    isLeft.current = false;

    for (const tell of untold.current) {
      tell();
    }

    untold.current = [];

    return () => {
      isLeft.current = true;
    };
  }, []);

  const lose = useCallback(
    (isConfirm: boolean, say?: () => void) => {
      if (importId === undefined) {
        return;
      }

      const lost = { id: crypto.randomUUID(), isConfirm };
      keepLost(client, importId, lost);

      untold.current = [
        ...untold.current,
        () => {
          if (takeLost(client, importId, lost)) {
            say?.();
          }
        },
      ];
    },
    [client, importId],
  );

  return { isLeft, lose };
}

const changesOf = (importId: string) => ({
  mutationKey: importScope(importId),
});

export const showsOwnChanges = (
  client: QueryClient,
  { id, revision }: Pick<ImportAnswer, "id" | "revision">,
): boolean =>
  client.isMutating(changesOf(id)) === 0 &&
  known(client, id).savedIn <= revision;

export function useOwnChanges({
  id,
  confirmed,
}: Pick<ImportAnswer, "confirmed" | "id">) {
  const isChanging = useIsMutating(changesOf(id)) > 0;

  const { data = NONE } = useQuery<OwnChanges>({
    queryKey: keyOf(id),
    queryFn: skipToken,
    gcTime: Number.POSITIVE_INFINITY,
  });

  return {
    isChanging,
    savedIn: data.savedIn,
    isLost: data.lost.some(({ isConfirm }) => !(isConfirm && confirmed)),
  };
}
