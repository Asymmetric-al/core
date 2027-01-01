import type {
  ImportAnswer,
  SavedAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useQueryClient } from "@tanstack/react-query";
import type { Mutation, QueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { askBeforeUnload } from "./choice-saves";
import type { ClearPress } from "./column-clear";
import { clearColumn, importScope } from "./import-api";
import type { ImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

interface ClearWish extends ClearPress {
  readonly column: number;
}

interface LostWish {
  readonly wish: ClearWish;
  readonly words: string;
}

type Send = (asked: ImportChange) => Promise<SavedAnswer>;

const clearIn = (view: ImportAnswer, column: number) =>
  view.columnModes?.find((each) => each.column === column)?.clear;

const isOffered = (view: ImportAnswer, { column, action }: ClearWish) =>
  clearIn(view, column)?.may.includes(action) === true;

const isAtStake = (view: ImportAnswer, wish: ClearWish) =>
  isOffered(view, wish) ||
  (wish.action === "take_back" && clearIn(view, wish.column)?.isOn === true);

const isAsSeen = (view: ImportAnswer, { column, seen }: ClearWish) =>
  seen === undefined || clearIn(view, column)?.since === seen.since;

const whyLost = (view: ImportAnswer, wish: ClearWish) => {
  if (!isOffered(view, wish)) {
    return CLEAR_NOTES.notSaved;
  }

  return clearIn(view, wish.column)?.values === wish.seen?.values
    ? CLEAR_NOTES.matchesChanged
    : CLEAR_NOTES.changed;
};

async function areChangesSaved(
  client: QueryClient,
  importId: string,
): Promise<boolean> {
  const changes = client.getMutationCache();
  const seen = new Set<Mutation>();

  const isIdle = () => {
    const underWay = changes.findAll({
      mutationKey: importScope(importId),
      status: "pending",
    });

    for (const change of underWay) {
      seen.add(change);
    }

    return underWay.length === 0;
  };

  if (!isIdle()) {
    await new Promise<void>((resolve) => {
      const stop = changes.subscribe(() => {
        if (isIdle()) {
          stop();
          resolve();
        }
      });
    });
  }

  return [...seen].every(({ state }) => state.status === "success");
}

export function useClearQueue({
  importId,
  shown,
  read,
}: {
  importId: string;
  shown: () => ImportAnswer | undefined;
  read: () => Promise<ImportAnswer | undefined>;
}) {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const queue = useRef<readonly ClearWish[]>([]);
  const running = useRef<Promise<void>>(null);
  const isLeft = useRef(false);
  const [waiting, setWaiting] = useState<readonly ClearWish[]>([]);
  const [lost, setLost] = useState<ReadonlyMap<number, LostWish>>(new Map());
  const isWaiting = waiting.length > 0;

  useEffect(() => (isWaiting ? askBeforeUnload() : undefined), [isWaiting]);
  useEffect(() => registerUnsavedWork(() => queue.current.length > 0), []);

  useLayoutEffect(() => {
    isLeft.current = false;

    return () => {
      isLeft.current = true;

      if (running.current !== null) {
        runDetached(running.current.finally(askBeforeUnload()));
      }
    };
  }, []);

  const keep = (wishes: readonly ClearWish[]) => {
    queue.current = wishes;
    setWaiting(wishes);
  };

  const takeOut = (wish: ClearWish) => {
    keep(queue.current.filter((each) => each !== wish));
  };

  const lose = (wish: ClearWish, words: string = CLEAR_NOTES.notSaved) => {
    setLost((before) => new Map(before).set(wish.column, { wish, words }));
  };

  const loseAll = () => {
    for (const wish of queue.current) {
      lose(wish);
    }

    keep([]);
  };

  const newest = async (savedIn: number) => {
    const known = shown();

    if (
      known !== undefined &&
      savedIn > 0 &&
      known.revision >= savedIn &&
      client.isMutating({ mutationKey: importScope(importId) }) === 0
    ) {
      return known;
    }

    const view = (await areChangesSaved(client, importId))
      ? await read()
      : undefined;

    return view !== undefined && view.revision >= savedIn ? view : undefined;
  };

  const saveInTurn = async (
    from: ImportAnswer | undefined,
    savedIn: number,
    send: Send,
  ): Promise<void> => {
    const [wish] = queue.current;

    if (wish === undefined) {
      return;
    }

    const view = from ?? (await newest(savedIn));
    const plan = view?.plan ?? undefined;

    if (view === undefined || plan === undefined) {
      loseAll();

      return;
    }

    if (!isOffered(view, wish) || !isAsSeen(view, wish)) {
      takeOut(wish);
      lose(wish, whyLost(view, wish));
      await saveInTurn(view, savedIn, send);

      return;
    }

    const { column, action, seen } = wish;

    try {
      const { revision } = await send({
        same: `clear/${view.revision}/${column}/${action}`,
        isForColumn: true,
        carryOut: async (operationId) => {
          const saved = await clearColumn(
            {
              importId,
              operationId: operationId(0),
              expectedRevision: view.revision,
            },
            {
              planRevision: plan.revision,
              column,
              action,
              values: seen?.values ?? undefined,
            },
          );

          if (!isLeft.current) {
            announce("");
            announce(
              action === "confirm" ? CLEAR_WORDS.saved : MODE_WORDS.saved,
            );
          }

          return saved;
        },
      });

      takeOut(wish);
      await saveInTurn(undefined, revision, send);
    } catch {
      takeOut(wish);
      loseAll();
    }
  };

  return {
    isWaiting,
    waits: (column: number) => waiting.some((wish) => wish.column === column),
    lost: (view: ImportAnswer, column: number) => {
      const last = lost.get(column);

      return last !== undefined && isAtStake(view, last.wish)
        ? last.words
        : undefined;
    },
    refuse: (wish: ClearWish) => {
      lose(wish);
    },
    press: (wish: ClearWish, view: ImportAnswer | undefined, send: Send) => {
      setLost(
        (before) =>
          new Map([...before].filter(([column]) => column !== wish.column)),
      );
      keep([...queue.current, wish]);

      if (running.current === null) {
        running.current = saveInTurn(view, 0, send).finally(() => {
          running.current = null;
        });
        runDetached(running.current);
      }
    },
  };
}

export type ClearQueue = ReturnType<typeof useClearQueue>;

export interface ColumnClears {
  readonly wait: (column: number) => boolean;
  readonly lost: (column: number) => string | undefined;
  readonly press: (wish: ClearWish) => void;
}
