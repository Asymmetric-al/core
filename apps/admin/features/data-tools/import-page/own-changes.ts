import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  skipToken,
  useIsMutating,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffectEvent, useLayoutEffect, useRef } from "react";

import { importScope } from "./import-api";
import { isSignedOut } from "./polling";

interface LostChange {
  readonly id: string;
  readonly isConfirm: boolean;
}

type Access = "open" | "refused" | "signed_out";

interface OwnChanges {
  readonly savedIn: number;
  readonly lost: readonly LostChange[];
  readonly access: Access;
}

const NONE: OwnChanges = { savedIn: 0, lost: [], access: "open" };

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

const accessAfter = (ended: Error | null): Access => {
  if (ended === null) {
    return "open";
  }

  return isSignedOut(ended) ? "signed_out" : "refused";
};

export const keepAccess = (
  client: QueryClient,
  importId: string,
  ended: Error | null,
) => {
  const access = accessAfter(ended);

  if (known(client, importId).access !== access) {
    keep(client, importId, { access });
  }
};

export const mayShow = (client: QueryClient, importId: string): boolean =>
  known(client, importId).access === "open";

const keepLost = (
  client: QueryClient,
  importId: string,
  change: LostChange,
) => {
  const { lost, access } = known(client, importId);

  if (access !== "refused") {
    keep(client, importId, { lost: [...lost, change] });
  }
};

const takeBack = (
  client: QueryClient,
  importId: string,
  ids: readonly string[],
): boolean => {
  const { lost } = known(client, importId);
  const isOpen = ids.every((id) => lost.some((each) => each.id === id));

  if (isOpen) {
    keep(client, importId, {
      lost: lost.filter(({ id }) => !ids.includes(id)),
    });
  }

  return isOpen;
};

export const forgetLost = (client: QueryClient, importId: string) => {
  keep(client, importId, { lost: [] });
};

interface Place {
  readonly isThere?: boolean;
  readonly comesBack?: boolean;
  readonly outlastsSession?: boolean;
  readonly hasUnsaved?: () => boolean;
  readonly letGo: () => void;
}

export function useLostChanges(
  importId: string | undefined,
  {
    isThere = true,
    comesBack = true,
    outlastsSession = false,
    hasUnsaved,
    letGo,
  }: Place,
) {
  const client = useQueryClient();
  const isLeft = useRef(false);
  const own = useRef<readonly string[]>([]);

  const isShown = () => importId === undefined || mayShow(client, importId);

  const lose = (isConfirm = false) => {
    if (importId === undefined || !(isLeft.current || isShown())) {
      return;
    }

    const id = crypto.randomUUID();
    keepLost(client, importId, { id, isConfirm });

    if (isLeft.current) {
      own.current = [...own.current, id];
    }
  };

  const settle = useCallback((): boolean => {
    const ids = own.current;
    own.current = [];

    return (
      importId === undefined ||
      ids.length === 0 ||
      (comesBack && takeBack(client, importId, ids))
    );
  }, [client, comesBack, importId]);

  const comeBack = (): boolean => {
    if (!isThere || !isLeft.current) {
      return true;
    }

    isLeft.current = false;
    const isOpen = settle();

    if (!isOpen) {
      letGo();
    }

    return isOpen;
  };

  const onBack = useEffectEvent(comeBack);

  const onLeave = useEffectEvent(() => {
    isLeft.current = true;

    if (hasUnsaved?.() === true) {
      if (outlastsSession || isShown()) {
        lose();
      }

      if (!comesBack) {
        letGo();
      }
    }
  });

  useLayoutEffect(() => {
    onBack();

    return () => {
      if (isThere) {
        onLeave();
      }
    };
  }, [isThere]);

  return { isLeft, lose, settle, comeBack };
}

const changesOf = (importId: string) => ({
  mutationKey: importScope(importId),
});

export const isOnItsWay = (client: QueryClient, importId: string): boolean =>
  client.isMutating(changesOf(importId)) > 0;

export const showsOwnChanges = (
  client: QueryClient,
  { id, revision }: Pick<ImportAnswer, "id" | "revision">,
): boolean => !isOnItsWay(client, id) && known(client, id).savedIn <= revision;

export const useIsChanging = (importId: string): boolean =>
  useIsMutating(changesOf(importId)) > 0;

export function useOwnChanges({
  id,
  confirmed,
}: Pick<ImportAnswer, "confirmed" | "id">) {
  const isChanging = useIsChanging(id);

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
