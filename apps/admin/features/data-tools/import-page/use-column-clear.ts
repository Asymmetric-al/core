import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { ClearPress } from "./column-clear";
import { clearColumn } from "./import-api";
import type { StepProps } from "./step-props";

interface ClearWish extends ClearPress {
  readonly column: number;
}

interface WaitingWish extends ClearWish {
  readonly failure: Error | null;
}

interface LostWish extends ClearWish {
  readonly words: string;
}

const requestsFor = (revision: number, column: number) =>
  `clear/${revision}/${column}/`;

const clearIn = ({ columnModes }: ImportAnswer, column: number) =>
  columnModes?.find((each) => each.column === column)?.clear;

const isOffered = (view: ImportAnswer, { column, action }: ClearWish) =>
  clearIn(view, column)?.may.includes(action) === true;

const isAsSeen = (view: ImportAnswer, { column, seen }: ClearWish) => {
  const clear = clearIn(view, column);

  return (
    seen === undefined ||
    (clear?.values === seen.values && clear.since === seen.since)
  );
};

const whyLost = (view: ImportAnswer, wish: ClearWish) => {
  if (isAsSeen(view, wish)) {
    return CLEAR_NOTES.notSaved;
  }

  return clearIn(view, wish.column)?.values === wish.seen?.values
    ? CLEAR_NOTES.matchesChanged
    : CLEAR_NOTES.changed;
};

export function useColumnClear({
  view,
  planRevision,
  waits,
  isHeld,
  failure,
  sending,
  change,
}: Pick<StepProps, "change" | "view"> & {
  planRevision: number;
  waits: boolean;
  isHeld: boolean;
  failure: Error | null;
  sending: string | undefined;
}) {
  const announce = useStatusAnnouncer();
  const [waiting, setWaiting] = useState<readonly WaitingWish[]>([]);
  const [lost, setLost] = useState<readonly LostWish[]>([]);

  const sent = useRef<{
    readonly revision: number;
    readonly failure: Error | null;
  }>(null);

  const gone = waiting.filter(
    (wish) =>
      isHeld ||
      (failure !== null && failure !== wish.failure) ||
      !isOffered(view, wish) ||
      !isAsSeen(view, wish),
  );

  if (gone.length > 0) {
    setWaiting(waiting.filter((wish) => !gone.includes(wish)));
    setLost([
      ...lost,
      ...gone.flatMap((wish) =>
        isOffered(view, wish) ? [{ ...wish, words: whyLost(view, wish) }] : [],
      ),
    ]);
  }

  const [next] = waiting;

  const saveNext = useEffectEvent((wish: WaitingWish) => {
    change({
      same: `${requestsFor(view.revision, wish.column)}${wish.action}`,
      isForColumn: true,
      carryOut: async (operationId) => {
        setWaiting((before) => before.filter((each) => each !== wish));

        const saved = await clearColumn(
          {
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: view.revision,
          },
          {
            planRevision,
            column: wish.column,
            action: wish.action,
            values: wish.seen?.values ?? undefined,
          },
        );

        announce("");
        announce(
          wish.action === "confirm" ? CLEAR_WORDS.saved : MODE_WORDS.saved,
        );

        return saved;
      },
    });
  });

  useEffect(() => {
    if (waits) {
      sent.current = null;

      return;
    }

    const isSent =
      sent.current?.revision === view.revision &&
      sent.current.failure === failure;

    if (next !== undefined && !isSent) {
      sent.current = { revision: view.revision, failure };
      saveNext(next);
    }
  }, [failure, next, view.revision, waits]);

  return {
    wait: (column: number) =>
      isHeld ||
      waiting.some((wish) => wish.column === column) ||
      sending?.startsWith(requestsFor(view.revision, column)) === true,
    lost: (column: number) =>
      lost.find((wish) => wish.column === column && isOffered(view, wish))
        ?.words,
    press: (wish: ClearWish) => {
      setLost((before) =>
        before.filter(({ column }) => column !== wish.column),
      );
      setWaiting((before) => [...before, { ...wish, failure }]);
    },
  };
}

export type ColumnClears = ReturnType<typeof useColumnClear>;
