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

interface Origin {
  readonly at: string;
  readonly run: string | null;
}

export interface OwnPress extends Origin {
  readonly id: string;
  readonly outcome: "accepted" | "sent" | Error;
  readonly toldAt?: string;
  readonly hasLostButton: boolean;
  readonly isPast: boolean;
}

type Access = "open" | "refused" | "signed_out";

interface OwnChanges {
  readonly savedIn: number;
  readonly lost: readonly LostChange[];
  readonly access: Access;
  readonly press?: OwnPress | undefined;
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

export const startPress = (
  client: QueryClient,
  importId: string,
  origin: Origin,
): string => {
  const id = crypto.randomUUID();

  keep(client, importId, {
    press: {
      ...origin,
      id,
      outcome: "sent",
      hasLostButton: false,
      isPast: false,
    },
  });

  return id;
};

export const changePress = (
  client: QueryClient,
  importId: string,
  id: string,
  changed:
    | Partial<Pick<OwnPress, "hasLostButton" | "isPast" | "outcome" | "toldAt">>
    | undefined,
) => {
  const { press } = known(client, importId);

  if (press?.id === id) {
    keep(client, importId, { press: changed && { ...press, ...changed } });
  }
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

export const isAway = (client: QueryClient, importId: string): boolean =>
  known(client, importId).access === "signed_out";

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

const areOpen = (
  client: QueryClient,
  importId: string,
  ids: readonly string[],
): boolean => {
  const { lost } = known(client, importId);

  return ids.every((id) => lost.some((each) => each.id === id));
};

const takeBack = (
  client: QueryClient,
  importId: string,
  ids: readonly string[],
): boolean => {
  const isOpen = areOpen(client, importId, ids);

  if (isOpen) {
    keep(client, importId, {
      lost: known(client, importId).lost.filter(({ id }) => !ids.includes(id)),
    });
  }

  return isOpen;
};

export const tellAbove = (
  client: QueryClient,
  importId: string,
  isConfirm = false,
): string => {
  const id = crypto.randomUUID();
  keepLost(client, importId, { id, isConfirm });

  return id;
};

export const forgetLost = (client: QueryClient, importId: string) => {
  keep(client, importId, { lost: [] });
};

interface Place {
  readonly isThere?: boolean;
  readonly comesBack?: boolean;
  readonly hasUnsaved?: () => boolean;
  readonly isConfirm?: () => boolean;
  readonly letGo: () => void;
}

export function useLostChanges(
  importId: string | undefined,
  { isThere = true, comesBack = true, hasUnsaved, isConfirm, letGo }: Place,
) {
  const client = useQueryClient();
  const isLeft = useRef(false);
  const own = useRef<readonly string[]>([]);

  const lose = (isOfConfirm = false) => {
    if (importId === undefined) {
      return;
    }

    const id = tellAbove(client, importId, isOfConfirm);

    if (isLeft.current) {
      own.current = [...own.current, id];
    }
  };

  const mayComeBack = useCallback(
    (): boolean =>
      importId === undefined || areOpen(client, importId, own.current),
    [client, importId],
  );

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
    if (!isLeft.current) {
      return true;
    }

    if (!isThere) {
      own.current = [];
      letGo();

      return false;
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
      lose(isConfirm?.());

      if (!comesBack) {
        letGo();
      }
    }
  });

  useLayoutEffect(() => {
    if (isThere) {
      onBack();
    }

    return () => {
      if (isThere) {
        onLeave();
      }
    };
  }, [isThere]);

  return { isLeft, lose, settle, mayComeBack, comeBack };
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

function useKnown(importId: string): OwnChanges {
  const { data = NONE } = useQuery<OwnChanges>({
    queryKey: keyOf(importId),
    queryFn: skipToken,
    gcTime: Number.POSITIVE_INFINITY,
  });

  return data;
}

export const useOwnPress = (importId: string): OwnPress | undefined =>
  useKnown(importId).press;

export function useOwnChanges({
  id,
  confirmed,
}: Pick<ImportAnswer, "confirmed" | "id">) {
  const isChanging = useIsChanging(id);
  const data = useKnown(id);

  const lost = data.lost.filter(({ isConfirm }) => !(isConfirm && confirmed));

  return {
    isChanging,
    savedIn: data.savedIn,
    isLost: lost.length > 0,
    isOnlyConfirm: lost.every(({ isConfirm }) => isConfirm),
  };
}
